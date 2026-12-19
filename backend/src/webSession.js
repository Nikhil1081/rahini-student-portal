// Browser sessions for the website and the Windows app.
// A browser marks its requests with `X-Rahini-Client: web`. For those, the
// long-lived refresh token never reaches JavaScript: it is moved out of the
// JSON response into an HttpOnly, SameSite=Strict cookie limited to /api/auth,
// and read back from that cookie on refresh and logout. Nothing sensitive is
// kept in browser storage. Phones keep using the Android Keystore.
import { config } from './config.js';

const NAME = 'rahini_rt';
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

export function readRefreshCookie(req) {
  const m = new RegExp(`(?:^|;\\s*)${NAME}=([^;]+)`).exec(req.headers.cookie || '');
  return m && TOKEN_RE.test(m[1]) ? m[1] : null;
}

const cookie = (req, value, maxAge) =>
  `${NAME}=${value}; Path=/api/auth; HttpOnly; SameSite=Strict${req.secure || config.isProduction ? '; Secure' : ''}; Max-Age=${maxAge}`;

export function webSession(req, res, next) {
  if (req.get('x-rahini-client') !== 'web') return next();
  if (req.body && typeof req.body === 'object' && !req.body.refreshToken) {
    const c = readRefreshCookie(req);
    if (c) req.body.refreshToken = c;
  }
  if (req.path === '/auth/logout') res.append('Set-Cookie', cookie(req, '', 0));
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && typeof body.refreshToken === 'string') {
      const exp = body.refreshExpiresAt ? new Date(body.refreshExpiresAt).getTime() : Date.now() + 86400000;
      res.append('Set-Cookie', cookie(req, body.refreshToken, Math.max(0, Math.floor((exp - Date.now()) / 1000))));
      const { refreshToken, ...rest } = body; // eslint-disable-line no-unused-vars
      return json({ ...rest, cookieSession: true });
    }
    // A failed refresh means the cookie is dead: remove it.
    if (req.path === '/auth/refresh' && res.statusCode === 401) res.append('Set-Cookie', cookie(req, '', 0));
    return json(body);
  };
  next();
}
