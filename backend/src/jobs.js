// Background jobs on PostgreSQL (no extra service): emails and periodic tasks.
// Workers claim jobs with FOR UPDATE SKIP LOCKED, so several API instances can
// share one queue without doing a job twice. Failures retry with exponential
// backoff (30 s, 1 min, 2 min ... capped at 1 hour), up to 8 attempts.
import { config, smtpConfigured } from './config.js';
import { system } from './db.js';
import { decrypt, emailIndex, encrypt } from './crypto.js';
import { sendTemplate } from './mailer.js';

const POLL_MS = 1000;
const BATCH = 10;
const PARALLEL = 2; // matches the SMTP connection pool
const URGENT = new Set(['password_reset', 'owner_invite', 'verify_email', 'password_changed', 'suspicious_login']);
let timer = null;
let running = false;
let stopped = false;
const periodic = [];

/** Queue an email. `to` and `data` are encrypted in the queue table. */
export async function enqueueEmail(q, template, to, data = {}, { dedupeKey = null, runAt = null } = {}) {
  if (!to) return;
  // Demonstration accounts never receive anything (they use reserved example domains anyway).
  if (isDemoAddress(to)) return;
  await q(
    `insert into jobs (kind, priority, payload, dedupe_key, run_at)
     select 'email', $1, $2, $3, coalesce($4, now())
     where not exists (select 1 from users where email = $5 and is_demo)
     on conflict do nothing`,
    [URGENT.has(template) ? 1 : template.startsWith('admin_') ? 2 : 5, JSON.stringify({ template, enc: encrypt(JSON.stringify({ to, data })) }), dedupeKey, runAt, String(to).toLowerCase()]
  );
}

/** Addresses of generated demonstration records (see src/demo.js). */
export const isDemoAddress = (to) => /@demo\.(example\.com|example\.org)$/i.test(String(to));

export async function enqueueJob(q, kind, payload = {}, { dedupeKey = null, runAt = null } = {}) {
  await q(
    `insert into jobs (kind, payload, dedupe_key, run_at) values ($1, $2, $3, coalesce($4, now())) on conflict do nothing`,
    [kind, JSON.stringify(payload), dedupeKey, runAt]
  );
}

const backoffMs = (attempt) => Math.min(3600000, 30000 * 2 ** Math.max(0, attempt - 1)) * (0.8 + Math.random() * 0.4);

async function sentInLast24h(q) {
  const { rows } = await q("select count(*)::int as n from email_log where status = 'sent' and created_at > now() - interval '24 hours'");
  return rows[0].n;
}

async function runEmail(job) {
  const { template, enc } = job.payload;
  const { to, data } = JSON.parse(decrypt(enc));
  const messageId = await sendTemplate(template, to, data);
  await system((q) => q(
    "insert into email_log (job_id, template, to_bidx, status, provider_id) values ($1, $2, $3, 'sent', $4)",
    [job.id, template, emailIndex(to), messageId || null]
  ));
}

const handlers = { email: runEmail };
export const registerHandler = (kind, fn) => { handlers[kind] = fn; };

async function runOne(job) {
  try {
    const fn = handlers[job.kind];
    if (!fn) throw new Error(`No handler for job kind ${job.kind}`);
    await fn(job);
    await system((q) => q(
      "update jobs set status = 'done', finished_at = now(), last_error = null, payload = '{}'::jsonb where id = $1", [job.id]));
  } catch (err) {
    const msg = String(err.message || err).slice(0, 500);
    const final = job.attempts >= job.max_attempts;
    await system(async (q) => {
      await q(
        `update jobs set status = $2, last_error = $3, run_at = now() + make_interval(secs => $4), locked_at = null,
           finished_at = case when $2 = 'failed' then now() else null end
         where id = $1`,
        [job.id, final ? 'failed' : 'queued', msg, final ? 0 : backoffMs(job.attempts) / 1000]
      );
      if (job.kind === 'email') {
        await q("insert into email_log (job_id, template, status, error) values ($1, $2, 'failed', $3)", [job.id, job.payload.template, msg]);
      }
    }).catch((e) => console.error('job bookkeeping failed', e.message));
  }
}

async function tick() {
  if (running || stopped) return;
  running = true;
  try {
    for (let round = 0; round < 10 && !stopped; round++) {
      const quotaLeft = smtpConfigured() ? config.mailDailyQuota - (await system(sentInLast24h)) : 0;
      const jobs = await system(async (q) => {
        const { rows } = await q(
          `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
           where id in (
             select id from jobs where status = 'queued' and run_at <= now()
               and (kind <> 'email' or $2::boolean)
             order by priority, run_at limit $1 for update skip locked)
           returning *`,
          [Math.min(BATCH, Math.max(1, smtpConfigured() ? Math.max(quotaLeft, 1) : BATCH)), smtpConfigured() && quotaLeft > 0]
        );
        return rows.sort((a, b) => a.priority - b.priority);
      });
      if (!jobs.length) break;
      for (let i = 0; i < jobs.length; i += PARALLEL) await Promise.all(jobs.slice(i, i + PARALLEL).map(runOne));
      if (jobs.length < BATCH) break;
    }
  } catch (err) {
    console.error('job worker error', err.message);
  } finally {
    running = false;
  }
}

/** Runs `fn` every `everyMs` from the worker loop (single-flight per process). */
export function every(name, everyMs, fn) {
  periodic.push({ name, everyMs, fn, last: 0, busy: false });
}

async function runPeriodic() {
  const now = Date.now();
  for (const p of periodic) {
    if (p.busy || now - p.last < p.everyMs) continue;
    p.busy = true;
    p.last = now;
    Promise.resolve().then(p.fn).catch((err) => console.error('periodic task %s failed: %s', p.name, err.message)).finally(() => { p.busy = false; });
  }
}

export async function startWorker() {
  // Jobs left "running" by a crashed process go back to the queue.
  await system((q) => q("update jobs set status = 'queued', locked_at = null where status = 'running' and locked_at < now() - interval '10 minutes'"));
  stopped = false;
  timer = setInterval(() => { tick(); runPeriodic(); }, POLL_MS);
  timer.unref();
}

export async function stopWorker() {
  stopped = true;
  if (timer) clearInterval(timer);
  for (let i = 0; i < 50 && running; i++) await new Promise((r) => setTimeout(r, 100));
}

export async function queueStats(q) {
  const { rows } = await q(
    `select
       count(*) filter (where status = 'queued')::int as queued,
       count(*) filter (where status = 'running')::int as running,
       count(*) filter (where status = 'failed' and finished_at > now() - interval '7 days')::int as failed_7d,
       count(*) filter (where status = 'queued' and kind = 'email')::int as emails_waiting,
       coalesce(extract(epoch from now() - min(run_at) filter (where status = 'queued' and run_at <= now())), 0)::int as oldest_wait_s
     from jobs`
  );
  const mail = await q(
    `select count(*) filter (where status = 'sent')::int as sent_24h, count(*) filter (where status = 'failed')::int as failed_24h
     from email_log where created_at > now() - interval '24 hours'`
  );
  return { ...rows[0], ...mail.rows[0], smtpConfigured: smtpConfigured(), dailyQuota: config.mailDailyQuota };
}
