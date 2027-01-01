// Application-issued API keys for backend services and integrations that the
// administrator creates (for example a college website form or a reporting
// script). Students never need or see these: they use their normal login.
//
// Format: rk_live_<id8>_<secret32><check4>. Only SHA-256(key) is stored; the full
// key is shown once. Verification is from an in-memory cache, refreshed by
// PostgreSQL NOTIFY on revoke/rotate, so revocation is immediate.
import crypto from 'node:crypto';
import pg from 'pg';
import { config } from './config.js';
import { system } from './db.js';
import { metrics } from './metrics.js';

export const API_SCOPES = {
  'students:read': 'Read student records (masked contacts)',
  'referrals:read': 'Read referral registrations and leads',
  'referrals:write': 'Create referral leads',
  'stats:read': 'Read aggregate statistics'
};

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const KEY_RE = /^rk_live_([0-9A-Za-z]{8})_([0-9A-Za-z]{32})([0-9A-Za-z]{4})$/;

function randomBase62(n) {
  let out = '';
  while (out.length < n) {
    for (const b of crypto.randomBytes(n * 2)) {
      if (b < 248) out += ALPHABET[b % 62];
      if (out.length === n) break;
    }
  }
  return out;
}
const checksum = (body) => {
  const d = crypto.createHash('sha256').update(body).digest();
  return [0, 1, 2, 3].map((i) => ALPHABET[d[i] % 62]).join('');
};
export const hashApiKey = (key) => crypto.createHash('sha256').update(key).digest();

export function generateApiKey() {
  const prefix = `rk_live_${randomBase62(8)}`;
  const body = `${prefix}_${randomBase62(32)}`;
  const key = body + checksum(body);
  return { key, prefix, last4: key.slice(-4), hash: hashApiKey(key) };
}

export function parseApiKey(raw) {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const m = KEY_RE.exec(raw);
  if (!m || checksum(raw.slice(0, -4)) !== m[3]) return null;
  return { key: raw, prefix: `rk_live_${m[1]}` };
}

/* ---------- Verification with cache ---------- */
const NOT_FOUND = Symbol('nf');
const cache = new Map(); // hex -> { v, exp }
const TTL = 60000;
const perKeyMinute = new Map(); // keyId -> { minute, n }
const usage = new Map(); // keyId -> { requests, errors, denied }
const failedByIp = new Map(); // ip -> { n, until }

function cacheGet(hex) {
  const e = cache.get(hex);
  if (!e) return undefined;
  if (e.exp < Date.now()) { cache.delete(hex); return undefined; }
  return e.v;
}

function bump(keyId, field) {
  const u = usage.get(keyId) || { requests: 0, errors: 0, denied: 0 };
  u[field] += 1;
  usage.set(keyId, u);
}

async function flushUsage() {
  if (!usage.size) return;
  const rows = [...usage.entries()];
  usage.clear();
  await system(async (q) => {
    for (const [keyId, u] of rows) {
      await q(
        `insert into api_key_daily (day, key_id, requests, errors, denied) values (current_date, $1, $2, $3, $4)
         on conflict (day, key_id) do update set requests = api_key_daily.requests + excluded.requests,
           errors = api_key_daily.errors + excluded.errors, denied = api_key_daily.denied + excluded.denied`,
        [keyId, u.requests, u.errors, u.denied]
      );
    }
  });
}
setInterval(() => flushUsage().catch((e) => console.error('api key usage flush failed', e.message)), 15000).unref();

const fail = (res, status, error, headers = {}) => {
  for (const [h, v] of Object.entries(headers)) res.setHeader(h, v);
  if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="rahini-api"');
  return res.status(status).json({ error });
};

/** Middleware: requireApiKey('students:read') */
export function requireApiKey(...scopes) {
  return async (req, res, next) => {
    try {
      const ip = req.ip;
      const f = failedByIp.get(ip);
      if (f && f.until > Date.now()) return fail(res, 429, 'Too many invalid API keys from this address.', { 'Retry-After': '900' });

      const auth = req.headers.authorization || '';
      const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-api-key'] || '').trim();
      const parsed = parseApiKey(raw);
      const deny = async () => {
        const e = failedByIp.get(ip) || { n: 0, until: 0, start: Date.now() };
        if (Date.now() - (e.start || 0) > 60000) { e.n = 0; e.start = Date.now(); }
        e.n += 1;
        if (e.n >= 20) e.until = Date.now() + 15 * 60000;
        failedByIp.set(ip, e);
        return fail(res, 401, 'Missing or invalid API key.');
      };
      if (!parsed) return deny();

      const hash = hashApiKey(parsed.key);
      const hex = hash.toString('hex');
      let entry = cacheGet(hex);
      if (entry === undefined) {
        const { rows } = await system((q) => q(
          'select id, scopes, expires_at, revoked_at, rate_per_minute from api_keys where key_hash = $1', [hash]));
        const r = rows[0];
        entry = r ? { id: r.id, scopes: new Set(r.scopes), expiresAt: r.expires_at?.getTime() || null, revoked: Boolean(r.revoked_at), rpm: r.rate_per_minute } : NOT_FOUND;
        cache.set(hex, { v: entry, exp: Date.now() + TTL });
        if (entry === NOT_FOUND) {
          // A real prefix with a wrong secret is a guessing attempt against that key.
          const p = await system((q) => q('select id from api_keys where prefix = $1', [parsed.prefix]));
          if (p.rows[0]) bump(p.rows[0].id, 'denied');
        }
      }
      if (entry === NOT_FOUND || entry.revoked || (entry.expiresAt && entry.expiresAt <= Date.now())) {
        if (entry !== NOT_FOUND) bump(entry.id, 'denied');
        return deny();
      }
      const missing = scopes.filter((s) => !entry.scopes.has(s));
      if (missing.length) {
        bump(entry.id, 'denied');
        return fail(res, 403, `This key needs the scope: ${missing.join(', ')}.`);
      }
      const minute = Math.floor(Date.now() / 60000);
      const c = perKeyMinute.get(entry.id);
      const count = c && c.minute === minute ? c.n + 1 : 1;
      perKeyMinute.set(entry.id, { minute, n: count });
      if (count > entry.rpm * config.rateLimitMultiplier) {
        bump(entry.id, 'denied');
        metrics.rateLimited('api_key');
        return fail(res, 429, 'Rate limit reached for this API key.', { 'Retry-After': String(60 - (Math.floor(Date.now() / 1000) % 60)) });
      }
      bump(entry.id, 'requests');
      res.on('finish', () => { if (res.statusCode >= 500) bump(entry.id, 'errors'); });
      req.apiKey = { id: entry.id, scopes: [...entry.scopes] };
      if (!entry.touched || Date.now() - entry.touched > 60000) {
        entry.touched = Date.now();
        system((q) => q('update api_keys set last_used_at = now(), last_used_ip = $2 where id = $1', [entry.id, ip || null]))
          .catch(() => {});
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function dropFromCache(hex) { cache.delete(hex); }
export function clearKeyCache() { cache.clear(); }

/** Listens for revoke/rotate on every instance; on a lost connection, clears the cache and reconnects. */
export async function listenForKeyChanges() {
  const client = new pg.Client({ connectionString: config.databaseUrl, ssl: config.databaseSsl ? { rejectUnauthorized: config.databaseSslVerify } : false });
  client.on('notification', (msg) => { if (msg.channel === 'api_key_changed') cache.delete(msg.payload); });
  client.on('error', (err) => {
    console.error('api key listener lost', err.message);
    cache.clear();
    setTimeout(() => listenForKeyChanges().catch(() => {}), 2000);
  });
  await client.connect();
  await client.query('listen api_key_changed');
  return client;
}
