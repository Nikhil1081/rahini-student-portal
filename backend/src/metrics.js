// Real request metrics, measured in this process and stored once a minute in
// metrics_minute. The admin System Health page reads only these numbers.
import os from 'node:os';

const MAX_SAMPLES = 20000;

function emptyMinute(ts) {
  return { ts, requests: 0, e5: 0, e4: 0, rejected: 0, sum: 0, samples: [], seen: 0, maxInflight: 0, users: new Set() };
}

const state = {
  startedAt: Date.now(),
  minute: emptyMinute(Math.floor(Date.now() / 60000) * 60000),
  history: [], // last 60 finished minutes
  activeUsers: new Map(), // userId -> last seen ms
  peakActiveUsers: 0,
  peakInflight: 0,
  totalRequests: 0,
  lastCpu: process.cpuUsage(),
  lastCpuAt: Date.now(),
  cpuPct: 0,
  rateLimited: {},
  pending: [] // finished minutes waiting to be stored
};

// Closes the current minute when the clock passes it: keeps it for the live
// view (history) and queues it for storage (pending).
function roll(now) {
  const ts = Math.floor(now / 60000) * 60000;
  if (ts === state.minute.ts) return;
  const done = state.minute;
  state.minute = emptyMinute(ts);
  state.history.push(done);
  if (state.history.length > 60) state.history.shift();
  state.pending.push(done);
  if (state.pending.length > 120) state.pending.shift();
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);

export function summarise(m) {
  const sorted = [...m.samples].sort((a, b) => a - b);
  return {
    ts: new Date(m.ts),
    requests: m.requests,
    errors5xx: m.e5,
    errors4xx: m.e4,
    rejected: m.rejected,
    avgMs: m.requests ? m.sum / m.requests : null,
    p50Ms: pct(sorted, 0.5),
    p95Ms: pct(sorted, 0.95),
    p99Ms: pct(sorted, 0.99),
    activeUsers: m.users.size,
    maxInflight: m.maxInflight
  };
}

export const metrics = {
  record(ms, status, userId) {
    const now = Date.now();
    roll(now);
    const m = state.minute;
    m.requests += 1;
    state.totalRequests += 1;
    m.sum += ms;
    // Reservoir sampling keeps percentiles honest under heavy load.
    m.seen += 1;
    if (m.samples.length < MAX_SAMPLES) m.samples.push(ms);
    else {
      const j = Math.floor(Math.random() * m.seen);
      if (j < MAX_SAMPLES) m.samples[j] = ms;
    }
    if (status >= 500) m.e5 += 1;
    else if (status >= 400) m.e4 += 1;
    if (userId) {
      m.users.add(userId);
      state.activeUsers.set(userId, now);
    }
  },
  shed() { state.minute.rejected += 1; },
  rateLimited(name) { state.rateLimited[name] = (state.rateLimited[name] || 0) + 1; },
  inflight(n) {
    if (n > state.minute.maxInflight) state.minute.maxInflight = n;
    if (n > state.peakInflight) state.peakInflight = n;
  },

  /** Users with a request in the last 5 minutes. */
  activeUsers() {
    const cutoff = Date.now() - 5 * 60000;
    let n = 0;
    for (const [id, t] of state.activeUsers) {
      if (t < cutoff) state.activeUsers.delete(id);
      else n += 1;
    }
    if (n > state.peakActiveUsers) state.peakActiveUsers = n;
    return n;
  },

  cpuPercent() {
    const now = Date.now();
    const usage = process.cpuUsage(state.lastCpu);
    const elapsedMs = now - state.lastCpuAt;
    if (elapsedMs >= 1000) {
      state.cpuPct = ((usage.user + usage.system) / 1000 / elapsedMs) * 100;
      state.lastCpu = process.cpuUsage();
      state.lastCpuAt = now;
    }
    return state.cpuPct;
  },

  /** Takes every finished minute not yet stored. */
  takeFinished() {
    roll(Date.now());
    return state.pending.splice(0).map(summarise);
  },

  snapshot() {
    const mem = process.memoryUsage();
    const recent = state.history.slice(-5);
    const reqs = recent.reduce((a, m) => a + m.requests, 0);
    const merged = { ...emptyMinute(0), requests: reqs, e5: recent.reduce((a, m) => a + m.e5, 0), sum: recent.reduce((a, m) => a + m.sum, 0), samples: recent.flatMap((m) => m.samples), users: new Set() };
    const s = summarise(merged);
    return {
      uptimeSec: Math.round((Date.now() - state.startedAt) / 1000),
      totalRequestsSinceStart: state.totalRequests,
      requestsLastMinute: state.history.at(-1)?.requests ?? 0,
      requestsCurrentMinute: state.minute.requests,
      last5min: { requests: reqs, avgMs: s.avgMs, p95Ms: s.p95Ms, errorRate: reqs ? merged.e5 / reqs : 0 },
      activeUsers: this.activeUsers(),
      peakActiveUsers: state.peakActiveUsers,
      peakInflight: state.peakInflight,
      rateLimited: state.rateLimited,
      process: {
        rssMb: Math.round(mem.rss / 1048576),
        heapUsedMb: Math.round(mem.heapUsed / 1048576),
        cpuPct: Math.round(this.cpuPercent() * 10) / 10,
        loadAvg: os.loadavg().map((x) => Math.round(x * 100) / 100),
        cpus: os.cpus().length,
        systemFreeMb: Math.round(os.freemem() / 1048576),
        systemTotalMb: Math.round(os.totalmem() / 1048576)
      }
    };
  }
};

/** Express middleware: times every request. */
export function measure(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    metrics.record(ms, res.statusCode, req.user?.sub || null);
  });
  next();
}
