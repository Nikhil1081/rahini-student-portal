// Sessions: a short-lived access token (JWT, 15 minutes) plus a long-lived,
// single-use refresh token (random, stored only as a SHA-256 hash).
//
// Each refresh returns a new pair and retires the old refresh token. Presenting
// a retired token again (a stolen copy) revokes the whole session family.
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { randomToken, sha256 } from './crypto.js';
import { withContext } from './db.js';

const REUSE_GRACE_MS = 20000; // two refreshes racing from one device

/** SUPER_ADMIN: role 'admin' AND the configured ADMIN_EMAIL. */
export function isAdminRow(u) {
  return Boolean(u && u.role === 'admin' && String(u.email).toLowerCase() === config.adminEmail);
}

/** COLLEGE_OWNER: role 'owner' AND the configured OWNER_EMAIL. */
export function isOwnerRow(u) {
  return Boolean(u && u.role === 'owner' && config.ownerEmail && String(u.email).toLowerCase() === config.ownerEmail);
}

export const isStaffRow = (u) => isAdminRow(u) || isOwnerRow(u);

/** SUPER_ADMIN | COLLEGE_OWNER | STUDENT. Anything else gets student rights at most. */
export function roleOf(u) {
  if (isAdminRow(u)) return 'SUPER_ADMIN';
  if (isOwnerRow(u)) return 'COLLEGE_OWNER';
  return 'STUDENT';
}

export function signAccessToken(user, sessionId) {
  return jwt.sign({ sub: user.id, tv: user.token_version || 0, sid: sessionId }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.accessTokenMinutes}m`
  });
}

export function signMfaToken(user) {
  return jwt.sign({ sub: user.id, tv: user.token_version || 0, purpose: 'mfa' }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '5m' });
}

export function verifyMfaToken(token) {
  const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  if (p.purpose !== 'mfa') throw new Error('wrong token purpose');
  return p;
}

/** New session for a user who just proved who they are. */
export async function createSession(q, user, meta = {}) {
  const refreshToken = randomToken(32);
  const days = isStaffRow(user) ? config.adminRefreshTokenDays : config.refreshTokenDays;
  const { rows } = await q(
    `insert into auth_sessions (user_id, family_id, token_hash, expires_at, ip, user_agent)
     values ($1, $2, $3, now() + make_interval(days => $4), $5, $6) returning id, expires_at`,
    [user.id, crypto.randomUUID(), sha256(refreshToken), days, meta.ip || null, String(meta.userAgent || '').slice(0, 300)]
  );
  return {
    accessToken: signAccessToken(user, rows[0].id),
    refreshToken,
    expiresIn: config.accessTokenMinutes * 60,
    refreshExpiresAt: rows[0].expires_at
  };
}

/** Exchanges a refresh token for a new pair. Returns { error } on failure. */
export async function refreshSession(refreshToken, meta = {}) {
  if (typeof refreshToken !== 'string' || refreshToken.length < 20 || refreshToken.length > 100) return { error: 'invalid' };
  return withContext('auth', null, async (q) => {
    const { rows } = await q(
      `select s.*, u.role, u.email, u.status, u.token_version, u.is_demo
       from auth_sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 for update of s`,
      [sha256(refreshToken)]
    );
    const s = rows[0];
    if (!s) return { error: 'invalid' };
    if (s.revoked_at || new Date(s.expires_at) <= new Date()) return { error: 'expired' };
    if (s.rotated_at) {
      if (Date.now() - new Date(s.rotated_at).getTime() < REUSE_GRACE_MS) return { error: 'retry' };
      // A retired token came back: treat as theft and end every session in this family.
      await q('update auth_sessions set revoked_at = now() where family_id = $1 and revoked_at is null', [s.family_id]);
      await q(`insert into login_events (user_id, success, reason, ip, user_agent) values ($1, false, 'refresh_token_reuse', $2, $3)`,
        [s.user_id, meta.ip || null, String(meta.userAgent || '').slice(0, 300)]);
      return { error: 'reused' };
    }
    if (s.status !== 'active' || s.is_demo) return { error: 'suspended' };
    const user = { id: s.user_id, role: s.role, email: s.email, token_version: s.token_version };
    const next = randomToken(32);
    // Students: sliding expiry, so a student who uses the app stays signed in.
    // Administrator and college owner: fixed expiry from sign-in (sign in again every day).
    const ins = await q(
      `insert into auth_sessions (user_id, family_id, token_hash, expires_at, ip, user_agent)
       values ($1, $2, $3, case when $7::boolean then $4::timestamptz else now() + make_interval(days => $8) end, $5, $6)
       returning id, expires_at`,
      [s.user_id, s.family_id, sha256(next), s.expires_at, meta.ip || null, String(meta.userAgent || '').slice(0, 300),
        isStaffRow(user), config.refreshTokenDays]
    );
    await q('update auth_sessions set rotated_at = now(), last_used_at = now() where id = $1', [s.id]);
    return {
      user,
      session: { accessToken: signAccessToken(user, ins.rows[0].id), refreshToken: next, expiresIn: config.accessTokenMinutes * 60, refreshExpiresAt: ins.rows[0].expires_at }
    };
  });
}

export async function revokeSessionByToken(refreshToken) {
  if (typeof refreshToken !== 'string') return;
  await withContext('auth', null, async (q) => {
    const { rows } = await q('select family_id from auth_sessions where token_hash = $1', [sha256(refreshToken)]);
    if (rows[0]) await q('update auth_sessions set revoked_at = now() where family_id = $1 and revoked_at is null', [rows[0].family_id]);
  });
}

/** Signs a user out everywhere: revokes refresh tokens and invalidates access tokens. */
export async function revokeAllSessions(q, userId) {
  await q('update auth_sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [userId]);
  await q('update users set token_version = token_version + 1 where id = $1', [userId]);
}
