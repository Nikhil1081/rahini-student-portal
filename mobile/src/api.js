import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// The app talks only to the college's own API. It holds no service keys of any kind.
export const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000/api';

const isWeb = Platform.OS === 'web';
const REFRESH_KEY = 'rp_refresh';
const PROFILE_KEY = 'rp_profile';
const TIMEOUT_MS = 20000;

// Access token: memory only (15 minutes). Refresh token: Android Keystore via
// SecureStore on phones. In a browser (website, Windows app) the server keeps it
// in an HttpOnly cookie that scripts cannot read; nothing goes in localStorage.
const COOKIE = 'cookie'; // marker: the browser holds the refresh token as a cookie
let accessToken = null;
let refreshToken = null;
let onSessionEnded = () => {};
let onPaused = () => {};
const memory = {};

const store = {
  get: (k) => (isWeb ? Promise.resolve(memory[k] ?? null) : SecureStore.getItemAsync(k)),
  set: (k, v) => (isWeb ? Promise.resolve((memory[k] = v)) : SecureStore.setItemAsync(k, v)),
  del: (k) => (isWeb ? Promise.resolve(delete memory[k]) : SecureStore.deleteItemAsync(k))
};

export const session = {
  async load() {
    if (isWeb) {
      refreshToken = COOKIE;
      const ok = await refresh().catch(() => false);
      if (!ok) refreshToken = null;
      return { hasSession: ok, profile: null };
    }
    refreshToken = await store.get(REFRESH_KEY);
    const p = await store.get(PROFILE_KEY);
    try { return { hasSession: Boolean(refreshToken), profile: p ? JSON.parse(p) : null }; } catch { return { hasSession: Boolean(refreshToken), profile: null }; }
  },
  async save(s, profile) {
    accessToken = s.accessToken;
    if (isWeb) { refreshToken = COOKIE; return; }
    refreshToken = s.refreshToken;
    await store.set(REFRESH_KEY, s.refreshToken);
    if (profile) await this.saveProfile(profile);
  },
  // Only what the start screen needs, so it can show instantly on the next launch.
  async saveProfile(u) {
    const slim = { id: u.id, fullName: u.fullName, email: u.email, studentId: u.studentId, isAdmin: u.isAdmin, isOwner: u.isOwner, isStaff: u.isStaff, accessRole: u.accessRole, mustChangePassword: u.mustChangePassword, role: u.role,
      referralCode: u.referralCode, referralLink: u.referralLink, emailVerified: u.emailVerified, courseId: u.courseId,
      mfaSetupRequired: u.mfaSetupRequired, mfaEnabled: u.mfaEnabled, mobile: u.mobile };
    await store.set(PROFILE_KEY, JSON.stringify(slim));
  },
  async clear() {
    const rt = refreshToken;
    accessToken = null;
    refreshToken = null;
    await store.del(REFRESH_KEY);
    await store.del(PROFILE_KEY);
    return rt;
  },
  onEnded(fn) { onSessionEnded = fn; },
  onPaused(fn) { onPaused = fn; },
  get hasRefresh() { return Boolean(refreshToken); }
};

export class ApiError extends Error {
  constructor(message, status, code, extra) {
    super(message);
    Object.assign(this, { status, code, ...extra });
  }
}

const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;

async function rawFetch(method, path, body, { auth = true, idempotencyKey } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(API_URL + path, {
      method,
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(isWeb ? { 'X-Rahini-Client': 'web' } : {}),
        ...(auth && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    });
  } finally {
    clearTimeout(t);
  }
}

// One refresh at a time, shared by every request that needs it.
let refreshing = null;
async function refresh() {
  if (!refreshToken) return false;
  if (!refreshing) {
    refreshing = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await rawFetch('POST', '/auth/refresh', isWeb ? {} : { refreshToken }, { auth: false });
        if (res.status === 409) { await new Promise((r) => setTimeout(r, 400)); continue; }
        if (!res.ok) return false;
        const s = await res.json();
        accessToken = s.accessToken;
        if (isWeb) { refreshToken = COOKIE; return true; }
        refreshToken = s.refreshToken;
        await store.set(REFRESH_KEY, s.refreshToken);
        return true;
      }
      return false;
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

const friendly = (err) => {
  if (err.name === 'AbortError') return 'The server is taking long to respond. It may be starting up; please try again in a moment.';
  return 'Cannot reach the server. Check your internet connection and try again.';
};

/**
 * api(method, path, body, { idempotent, retry })
 * - renews the session automatically when the access token expires;
 * - retries GETs on network errors (1 s, then 3 s);
 * - sends an Idempotency-Key on POSTs marked idempotent, so a retry cannot create a duplicate.
 */
export async function api(method, path, body, opts = {}) {
  const idempotencyKey = opts.idempotent ? (opts.idempotencyKey || newKey()) : undefined;
  const retries = opts.retry ?? (method === 'GET' || idempotencyKey ? 2 : 0);
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      if (!accessToken && refreshToken && opts.auth !== false) await refresh();
      res = await rawFetch(method, path, body, { idempotencyKey, auth: opts.auth !== false });
      if (res.status === 401 && opts.auth !== false && refreshToken) {
        const data = await res.clone().json().catch(() => ({}));
        if (['token_expired', 'invalid_token'].includes(data.code) && (await refresh())) {
          res = await rawFetch(method, path, body, { idempotencyKey });
        }
      }
      break;
    } catch (err) {
      if (attempt >= retries) throw new ApiError(friendly(err), 0, 'network');
      await new Promise((r) => setTimeout(r, attempt === 0 ? 1000 : 3000));
    }
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401 && opts.auth !== false && !path.startsWith('/auth/')) {
    await session.clear();
    onSessionEnded();
  }
  if (res.status === 503 && data && data.code === 'service_paused') onPaused(data.error);
  if (!res.ok) {
    const retryAfter = Number(res.headers.get('retry-after')) || undefined;
    throw new ApiError((data && data.error) || 'Something went wrong. Please try again.', res.status, data && data.code, { retryAfter, data });
  }
  return data;
}

export async function logout() {
  const rt = await session.clear();
  if (rt) rawFetch('POST', '/auth/logout', isWeb ? {} : { refreshToken: rt }, { auth: false }).catch(() => {});
}
