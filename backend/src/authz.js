// Authentication and authorisation middleware.
// Access is decided from the database on every request (role, status, email,
// session version), never from claims inside a token. A short per-process cache
// (15 s) keeps this to one indexed lookup per user per 15 seconds.
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { system } from './db.js';
import { isAdminRow } from './sessions.js';
import { UUID_RE } from './http.js';
import { pauseState, pausedBody } from './pause.js';

const userCache = new Map(); // id -> { v, exp }
const CACHE_MS = 15000;

export function invalidateUser(id) { userCache.delete(id); }

async function loadUser(id) {
  const hit = userCache.get(id);
  if (hit && hit.exp > Date.now()) return hit.v;
  const { rows } = await system((q) => q(
    'select id, role, email, status, token_version, mfa_enabled_at from users where id = $1', [id]));
  const v = rows[0] || null;
  userCache.set(id, { v, exp: Date.now() + CACHE_MS });
  if (userCache.size > 20000) userCache.delete(userCache.keys().next().value);
  return v;
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in.', code: 'login_required' });
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return res.status(401).json({ error: expired ? 'Session expired.' : 'Please log in again.', code: expired ? 'token_expired' : 'invalid_token' });
  }
  if (payload.purpose || !UUID_RE.test(String(payload.sub || ''))) return res.status(401).json({ error: 'Please log in again.', code: 'invalid_token' });

  loadUser(payload.sub)
    .then((u) => {
      if (!u || u.token_version !== payload.tv) return res.status(401).json({ error: 'Please log in again.', code: 'session_revoked' });
      if (u.status !== 'active') return res.status(403).json({ error: 'This account is suspended. Contact the college office.', code: 'suspended' });
      const isAdmin = isAdminRow(u);
      return (isAdmin ? Promise.resolve({ paused: false }) : pauseState()).then((ps) => {
      if (ps.paused) return res.status(503).json(pausedBody(ps));
      req.user = {
        sub: u.id,
        isAdmin,
        ctx: isAdmin ? 'admin' : 'student',
        sessionId: payload.sid || null,
        mfaSetupRequired: isAdmin && config.adminRequireMfa && !u.mfa_enabled_at
      };
      next();
      });
    })
    .catch(next);
}

/** Administrator only. With ADMIN_REQUIRE_MFA, an admin without two-factor set up can only reach the set-up routes. */
export function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) {
    console.warn('Blocked non-admin request to %s %s', req.method, req.originalUrl.split('?')[0]);
    return res.status(403).json({ error: 'Administrator access only.', code: 'forbidden' });
  }
  if (req.user.mfaSetupRequired && !req.path.startsWith('/mfa')) {
    return res.status(403).json({ error: 'Set up two-factor sign-in to use the admin console.', code: 'mfa_setup_required' });
  }
  next();
}

export function requireStudent(req, res, next) {
  if (req.user?.isAdmin) return res.status(403).json({ error: 'This is for student accounts.', code: 'students_only' });
  next();
}
