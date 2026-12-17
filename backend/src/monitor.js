// Periodic tasks: store each minute's metrics, raise and resolve alerts, clean
// old data and send the administrator's registration digest. Every number comes
// from real measurements; nothing here is estimated or simulated.
import { config, smtpConfigured } from './config.js';
import { poolStats, system } from './db.js';
import { enqueueEmail, every, queueStats } from './jobs.js';
import { metrics } from './metrics.js';
import { hashQueueDepth } from './passwords.js';

export function startMonitor() {
  every('metrics-flush', 15000, flushMetrics);
  every('alerts', 60000, evaluateAlerts);
  every('cleanup', 60 * 60000, cleanup);
  every('admin-digest', 15 * 60000, adminDigest);
}

export async function flushMetrics() {
  const finished = metrics.takeFinished();
  if (!finished.length) return;
  const p = poolStats();
  const snap = metrics.snapshot();
  for (const m of finished) await system((q) => q(
    `insert into metrics_minute (ts, requests, errors_5xx, errors_4xx, rejected, avg_ms, p50_ms, p95_ms, p99_ms, active_users,
       max_inflight, pool_total, pool_waiting, rss_mb, cpu_pct)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) on conflict (ts) do nothing`,
    [m.ts, m.requests, m.errors5xx, m.errors4xx, m.rejected, m.avgMs, m.p50Ms, m.p95Ms, m.p99Ms, m.activeUsers,
      m.maxInflight, p.total, p.waiting, snap.process.rssMb, snap.process.cpuPct]
  ));
}

async function raise(q, kind, severity, message) {
  const open = await q('select id from alerts where kind = $1 and resolved_at is null', [kind]);
  if (open.rows.length) return;
  await q('insert into alerts (kind, severity, message) values ($1, $2, $3)', [kind, severity, message]);
  if (severity !== 'info') {
    await enqueueEmail(q, 'admin_alert', config.adminNotifyEmail,
      { kind, severity, message, when: new Date().toISOString() }, { dedupeKey: `alert:${kind}` });
  }
}
const resolve = (q, kind) => q('update alerts set resolved_at = now() where kind = $1 and resolved_at is null', [kind]);

export async function evaluateAlerts() {
  await system(async (q) => {
    const last = (await q('select * from metrics_minute order by ts desc limit 5')).rows;
    const reqs = last.reduce((a, r) => a + r.requests, 0);
    const e5 = last.reduce((a, r) => a + r.errors_5xx, 0);
    const rejected = last.reduce((a, r) => a + r.rejected, 0);
    const p95 = Math.max(0, ...last.map((r) => r.p95_ms || 0));
    const cpu = Math.max(0, ...last.map((r) => r.cpu_pct || 0));
    const poolWaiting = Math.max(0, ...last.map((r) => r.pool_waiting || 0));

    const checks = [
      ['server_overload', rejected > 0 || p95 > 2000 || cpu > 85, 'critical',
        `Server under heavy load in the last 5 minutes: ${rejected} requests shed, p95 ${Math.round(p95)} ms, CPU up to ${Math.round(cpu)}%.`],
      ['api_failures', reqs >= 20 && e5 / reqs > 0.05, 'critical',
        `${e5} of ${reqs} requests failed with a server error in the last 5 minutes.`],
      ['db_connections', poolWaiting > 0 || poolStats().waiting > 0, 'warning',
        `Requests waited for a database connection (pool of ${config.dbPoolMax}).`]
    ];

    const hourAvg = (await q("select coalesce(avg(requests), 0)::float as a from metrics_minute where ts > now() - interval '1 hour'")).rows[0].a;
    const lastMin = last[0]?.requests || 0;
    checks.push(['traffic_spike', lastMin > 300 && lastMin > hourAvg * 5, 'warning',
      `Traffic spike: ${lastMin} requests in one minute against an hourly average of ${Math.round(hourAvg)}.`]);

    const mail = (await q(`select count(*) filter (where status = 'failed')::int as failed,
                                  count(*) filter (where status = 'sent')::int as sent
                           from email_log where created_at > now() - interval '24 hours'`)).rows[0];
    const recentMailFail = (await q("select count(*)::int as n from email_log where status = 'failed' and created_at > now() - interval '15 minutes'")).rows[0].n;
    checks.push(['email_failures', recentMailFail > 0, 'warning', `${recentMailFail} email deliveries failed in the last 15 minutes.`]);
    checks.push(['email_quota', smtpConfigured() && mail.sent >= config.mailDailyQuota * 0.8, 'warning',
      `${mail.sent} of ${config.mailDailyQuota} daily emails used.`]);
    const waitingMail = (await q("select count(*)::int as n from jobs where kind = 'email' and status = 'queued' and created_at < now() - interval '30 minutes'")).rows[0].n;
    checks.push(['email_not_configured', !smtpConfigured() && waitingMail > 0, 'warning',
      `${waitingMail} emails are waiting because SMTP is not configured.`]);

    const fails = (await q(`select count(*)::int as n, count(distinct ip)::int as ips from login_events
                            where not success and created_at > now() - interval '15 minutes'`)).rows[0];
    const reuse = (await q(`select count(*)::int as n from login_events where reason = 'refresh_token_reuse' and created_at > now() - interval '1 hour'`)).rows[0].n;
    checks.push(['suspicious_logins', fails.n > 50 || reuse > 0, 'warning',
      `${fails.n} failed sign-ins from ${fails.ips} addresses in 15 minutes${reuse ? `, ${reuse} stolen-token attempts in the last hour` : ''}.`]);

    const dbBytes = Number((await q('select pg_database_size(current_database()) as b')).rows[0].b);
    const limitBytes = config.dbStorageLimitMb * 1048576;
    checks.push(['storage', dbBytes > limitBytes * 0.8, 'warning',
      `Database uses ${Math.round(dbBytes / 1048576)} MB of ${config.dbStorageLimitMb} MB.`]);

    const failedJobs = (await q("select count(*)::int as n from jobs where status = 'failed' and finished_at > now() - interval '1 hour'")).rows[0].n;
    checks.push(['failed_jobs', failedJobs > 0, 'warning', `${failedJobs} background jobs failed permanently in the last hour.`]);

    for (const [kind, bad, severity, message] of checks) {
      if (bad) await raise(q, kind, severity, message);
      else await resolve(q, kind);
    }
  });
}

async function cleanup() {
  await system(async (q) => {
    await q("delete from idempotency_keys where created_at < now() - interval '24 hours'");
    await q("delete from auth_sessions where expires_at < now() - interval '7 days'");
    await q("delete from email_tokens where expires_at < now() - interval '7 days'");
    await q("delete from jobs where status = 'done' and finished_at < now() - interval '14 days'");
    await q("delete from login_events where created_at < now() - interval '180 days'");
    await q("delete from metrics_minute where ts < now() - interval '30 days'");
    await q("delete from error_log where created_at < now() - interval '30 days'");
    await q("delete from login_throttle where window_start < now() - interval '1 day' and (locked_until is null or locked_until < now())");
  });
}

async function adminDigest() {
  await system(async (q) => {
    const on = (await q("select value from app_settings where key = 'notify_admin_on_registration'")).rows[0]?.value;
    if (on === false) return;
    const last = (await q("select value from app_settings where key = 'admin_digest_last'")).rows[0]?.value;
    const since = last ? new Date(last) : new Date(Date.now() - 15 * 60000);
    const { rows } = await q(
      `select count(*)::int as n, count(r.id)::int as referred
       from users u left join referral_registrations r on r.referee_id = u.id
       where u.role = 'student' and u.created_at > $1`, [since]);
    await q(`insert into app_settings (key, value) values ('admin_digest_last', to_jsonb(now()::text))
             on conflict (key) do update set value = excluded.value, updated_at = now()`);
    if (rows[0].n > 0) {
      await enqueueEmail(q, 'admin_registrations', config.adminNotifyEmail, { count: rows[0].n, referred: rows[0].referred });
    }
  });
}

/** Everything the System Health page shows. Real values only; null where not measurable. */
export async function healthReport() {
  const snap = metrics.snapshot();
  return system(async (q) => {
    const db = await q(`select pg_database_size(current_database())::bigint as bytes,
                               (select count(*) from pg_stat_activity where datname = current_database())::int as connections,
                               (select setting::int from pg_settings where name = 'max_connections') as max_connections`);
    const users = await q(`select count(*) filter (where role = 'student')::int as students,
                                  count(*) filter (where role = 'student' and created_at > now() - interval '24 hours')::int as students_24h,
                                  count(*) filter (where status = 'suspended')::int as suspended
                           from users`);
    const totals = await q(`select coalesce(sum(requests), 0)::bigint as requests, coalesce(sum(errors_5xx), 0)::bigint as e5,
                                   coalesce(max(active_users), 0)::int as peak_active, coalesce(max(max_inflight), 0)::int as peak_inflight
                            from metrics_minute where ts > now() - interval '30 days'`);
    const series = await q(`select ts, requests, errors_5xx, avg_ms, p95_ms, active_users, rss_mb, cpu_pct
                            from metrics_minute where ts > now() - interval '60 minutes' order by ts`);
    const alerts = await q('select id, kind, severity, message, created_at, resolved_at from alerts order by created_at desc limit 20');
    const errors = await q('select route, message, created_at from error_log order by created_at desc limit 20');
    const queue = await queueStats(q);
    const tables = await q(`select relname as name, pg_total_relation_size(relid)::bigint as bytes
                            from pg_catalog.pg_statio_user_tables order by 2 desc limit 8`);
    const apiKeys = await q(`select count(*) filter (where revoked_at is null and (expires_at is null or expires_at > now()))::int as active,
                                    coalesce((select sum(requests) from api_key_daily where day = current_date), 0)::int as requests_today
                             from api_keys`);
    return {
      generatedAt: new Date().toISOString(),
      server: { status: 'up', ...snap, hashQueue: hashQueueDepth() },
      database: {
        status: 'up',
        sizeMb: Math.round(Number(db.rows[0].bytes) / 1048576),
        storageLimitMb: config.dbStorageLimitMb,
        connections: db.rows[0].connections,
        maxConnections: db.rows[0].max_connections,
        pool: poolStats(),
        largestTables: tables.rows.map((t) => ({ name: t.name, mb: Math.round((Number(t.bytes) / 1048576) * 10) / 10 }))
      },
      users: users.rows[0],
      traffic30d: { requests: Number(totals.rows[0].requests), errors5xx: Number(totals.rows[0].e5), peakActiveUsers: totals.rows[0].peak_active, peakInflight: totals.rows[0].peak_inflight },
      series: series.rows,
      email: queue,
      apiKeys: apiKeys.rows[0],
      alerts: alerts.rows,
      recentErrors: errors.rows
    };
  });
}
