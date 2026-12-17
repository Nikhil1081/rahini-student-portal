// Traffic management: endpoint-specific rate limits, priority-based overload
// shedding, and idempotency keys for operations that must happen once.
//
// Limits are in memory per instance (correct for one instance). For several
// instances, swap the Map for Redis with the same keys; see docs/SCALING.md.
import { config } from './config.js';
import { withContext } from './db.js';
import { metrics } from './metrics.js';

const buckets = new Map(); // key -> { count, resetAt }

function sweep() {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
}
setInterval(sweep, 60000).unref();

/**
 * limit({ name, windowMs, max, by: 'ip' | 'user' | (req) => string })
 * Colleges often share one public IP, so per-IP limits are generous and per-user
 * or per-account limits do the precise work.
 */
export function limit({ name, windowMs, max, by = 'ip', message = 'Too many requests. Please wait a moment and try again.' }) {
  const cap = Math.max(1, Math.round(max * config.rateLimitMultiplier));
  return (req, res, next) => {
    const who = typeof by === 'function' ? by(req) : by === 'user' ? req.user?.sub || req.apiKey?.id || `ip:${req.ip}` : `ip:${req.ip}`;
    if (!who) return next();
    const key = `${name}|${who}`;
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    const remaining = Math.max(0, cap - b.count);
    const resetSec = Math.ceil((b.resetAt - now) / 1000);
    res.setHeader('RateLimit', `limit=${cap}, remaining=${remaining}, reset=${resetSec}`);
    if (b.count > cap) {
      metrics.rateLimited(name);
      res.setHeader('Retry-After', String(resetSec));
      return res.status(429).json({ error: message });
    }
    next();
  };
}

/* ---------- Overload shedding ---------- */
// Critical work (sign-in, registration, referrals, password recovery) may use
// the whole capacity; normal reads stop at 80%; heavy work (exports, analytics)
// runs two at a time and only while the server is under half load.
let inflight = 0;
let heavyActive = 0;
export const currentInflight = () => inflight;

export function priority(level = 'normal') {
  return (req, res, next) => {
    const max = config.maxInflight;
    const ceiling = level === 'critical' ? max : level === 'heavy' ? Math.floor(max * 0.5) : Math.floor(max * 0.8);
    if (inflight >= ceiling || (level === 'heavy' && heavyActive >= 2)) {
      metrics.shed();
      res.setHeader('Retry-After', level === 'heavy' ? '10' : '2');
      return res.status(503).json({ error: 'The server is busy. Please try again in a few seconds.' });
    }
    inflight += 1;
    if (level === 'heavy') heavyActive += 1;
    metrics.inflight(inflight);
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      inflight -= 1;
      if (level === 'heavy') heavyActive -= 1;
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
}

/* ---------- Idempotency ---------- */
// Clients send `Idempotency-Key: <uuid>` on registration and referral
// submission. A retry with the same key gets the first response instead of
// creating a second record; a retry while the first is still running gets 409.
const KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;

export function idempotent(scopeName) {
  return async (req, res, next) => {
    const key = req.get('idempotency-key');
    if (!key) return next();
    if (!KEY_RE.test(key)) return res.status(400).json({ error: 'Invalid Idempotency-Key header.' });
    const scope = `${scopeName}:${req.user?.sub || req.ip}`;
    try {
      const existing = await withContext('system', null, async (q) => {
        const ins = await q(
          `insert into idempotency_keys (scope, key) values ($1, $2) on conflict do nothing returning key`, [scope, key]);
        if (ins.rows.length) return null;
        const { rows } = await q('select status, http_status, response from idempotency_keys where scope = $1 and key = $2', [scope, key]);
        return rows[0];
      });
      if (existing) {
        if (existing.status === 'done') return res.status(existing.http_status).set('Idempotent-Replay', 'true').json(existing.response);
        return res.status(409).json({ error: 'This request is already being processed.' });
      }
    } catch (err) {
      return next(err);
    }
    // Store the outcome BEFORE replying, so a retry that arrives right after the
    // reply always finds it (never "still processing").
    const json = res.json.bind(res);
    res.json = (body) => {
      const status = res.statusCode;
      const save = status < 500
        ? withContext('system', null, (q) => q(
          "update idempotency_keys set status = 'done', http_status = $3, response = $4 where scope = $1 and key = $2",
          [scope, key, status, JSON.stringify(body)]))
        : withContext('system', null, (q) => q('delete from idempotency_keys where scope = $1 and key = $2', [scope, key]));
      save.catch((err) => console.error('idempotency save failed', err.message)).finally(() => json(body));
      return res;
    };
    next();
  };
}
