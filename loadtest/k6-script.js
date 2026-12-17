// k6 load test: realistic student and administrator behaviour.
//   k6 run -e BASE=http://localhost:4000 -e VUS=500 -e HOLD=90s loadtest/k6-script.js
// Students: start the app, log in (or register, 15%), then browse with 3-8 s of
// thinking between actions, sometimes submitting a referral, opening a referral
// link, confirming an email or asking for a password reset.
// Administrator: 2 users refreshing the dashboard, searching, filtering and paging.
import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://localhost:4000';
const API = `${BASE}/api`;
const VUS = Number(__ENV.VUS || 50);
const HOLD = __ENV.HOLD || '90s';
const RAMP = __ENV.RAMP || '30s';
const fx = JSON.parse(open('./fixtures.json'));
const codes = new SharedArray('codes', () => fx.codes);
const tokens = new SharedArray('tokens', () => fx.verifyTokens);

const registered = new Counter('registrations_created');
const referralsMade = new Counter('referrals_created');
const unexpected = new Counter('unexpected_errors');
const critical = new Trend('critical_ms', true);

export const options = {
  discardResponseBodies: false,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  scenarios: {
    students: { executor: 'ramping-vus', exec: 'student', startVUs: 0, stages: [{ duration: RAMP, target: VUS }, { duration: HOLD, target: VUS }, { duration: '15s', target: 0 }], gracefulRampDown: '20s' },
    admin: { executor: 'constant-vus', exec: 'admin', vus: 2, duration: `${parseInt(RAMP, 10) + parseInt(HOLD, 10) + 15}s` }
  },
  thresholds: {
    'http_req_duration{kind:interactive}': ['p(95)<500'],
    unexpected_errors: ['count<1'],
    checks: ['rate>0.99']
  }
};

const J = { headers: { 'Content-Type': 'application/json' } };
const auth = (t, extra = {}) => ({ headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}`, ...extra }, tags: { kind: 'interactive' } });
const think = () => sleep(3 + Math.random() * 5);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
// Expected business answers (validation, duplicate, rate limit) are not failures.
const ok = (r, allowed = [200, 201]) => {
  const good = allowed.includes(r.status);
  if (!good && r.status >= 500) unexpected.add(1, { url: r.request.url.replace(/[?].*/, '') });
  return good;
};

let session = null;

function startApp() {
  group('startup', () => {
    const r = http.get(`${API}/courses`, { tags: { kind: 'interactive' } });
    check(r, { 'courses 200': (x) => ok(x) });
  });
}

function loginOrRegister() {
  const vu = exec.vu.idInTest;
  if (Math.random() < 0.15) {
    const id = `${fx.runId}-${vu}-${exec.vu.iterationInScenario}-${Math.floor(Math.random() * 1e9)}`;
    const mobile = `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    const body = { fullName: `Load Tester ${id}`, email: `lt-${id}@loadtest.invalid`, mobile, courseId: 'dmlt', password: 'LoadTest123' };
    if (Math.random() < 0.5) body.referralCode = pick(codes);
    const r = http.post(`${API}/auth/register`, JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `k6-${id}` }, tags: { kind: 'critical', name: 'register' } });
    critical.add(r.timings.duration, { op: 'register' });
    if (check(r, { 'register 201': (x) => ok(x, [201]) })) { registered.add(1); return r.json(); }
    return null;
  }
  const n = (vu * 7919 + exec.vu.iterationInScenario) % fx.users;
  const r = http.post(`${API}/auth/login`, JSON.stringify({ email: `synth${n}@loadtest.invalid`, password: fx.password }), { headers: J.headers, tags: { kind: 'critical', name: 'login' } });
  critical.add(r.timings.duration, { op: 'login' });
  return check(r, { 'login 200': (x) => ok(x) }) ? r.json() : null;
}

export function student() {
  if (!session) {
    startApp();
    session = loginOrRegister();
    if (!session) { sleep(2); return; }
  }
  const t = session.accessToken;
  const roll = Math.random();
  if (roll < 0.45) {
    check(http.get(`${API}/me`, auth(t)), { 'me 200': (x) => ok(x) });
    check(http.get(`${API}/notices`, auth(t)), { 'notices 200': (x) => ok(x) });
  } else if (roll < 0.70) {
    check(http.get(`${API}/me/referrals`, auth(t)), { 'my referrals 200': (x) => ok(x) });
    check(http.get(`${API}/referrals`, auth(t)), { 'leads 200': (x) => ok(x) });
  } else if (roll < 0.78) {
    const mobile = `8${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    const r = http.post(`${API}/referrals`, JSON.stringify({ friendName: 'Load Friend', friendMobile: mobile, courseId: 'otat' }),
      auth(t, { 'Idempotency-Key': `k6-lead-${exec.vu.idInTest}-${Date.now()}-${Math.floor(Math.random() * 1e6)}` }));
    critical.add(r.timings.duration, { op: 'referral' });
    if (check(r, { 'referral 201/409/429': (x) => ok(x, [201, 409, 429]) }) && r.status === 201) referralsMade.add(1);
  } else if (roll < 0.86) {
    const code = pick(codes);
    check(http.get(`${BASE}/r/${code}`, { tags: { kind: 'interactive', name: 'referral-link' } }), { 'referral link 200': (x) => ok(x) });
    check(http.get(`${API}/referral-codes/${code}`, { tags: { kind: 'interactive' } }), { 'code check 200': (x) => ok(x, [200, 429]) });
  } else if (roll < 0.91) {
    const r = http.get(`${BASE}/verify-email?token=${pick(tokens)}`, { tags: { kind: 'interactive', name: 'verify-email' } });
    check(r, { 'verify page 200/400': (x) => ok(x, [200, 400]) });
  } else if (roll < 0.95) {
    const n = Math.floor(Math.random() * fx.users);
    const r = http.post(`${API}/auth/forgot`, JSON.stringify({ email: `synth${n}@loadtest.invalid` }), { headers: J.headers, tags: { kind: 'critical', name: 'forgot' } });
    critical.add(r.timings.duration, { op: 'forgot' });
    check(r, { 'forgot 200': (x) => ok(x) });
  } else {
    check(http.get(`${API}/courses`, { tags: { kind: 'interactive' } }), { 'courses 200': (x) => ok(x) });
  }
  think();
}

let adminToken = null;
export function admin() {
  if (!adminToken) adminToken = fx.adminAccessToken;
  const a = (path) => http.get(`${API}${path}`, auth(adminToken, {}));
  const q = ['synth12', 'Synthetic Student 42', '6100000123', 'RPMC-LT', ''][Math.floor(Math.random() * 5)];
  check(a('/admin/stats'), { 'admin stats 200': (x) => ok(x) });
  check(a(`/admin/students?page=${1 + Math.floor(Math.random() * 20)}&pageSize=25&q=${encodeURIComponent(q)}&sort=${pick(['registered', 'total', 'name'])}`), { 'table 1 200': (x) => ok(x) });
  check(a(`/admin/referral-registrations?page=1&pageSize=25&status=${pick(['pending', 'approved', ''])}`), { 'table 2 200': (x) => ok(x) });
  check(a('/admin/health'), { 'health 200': (x) => ok(x) });
  sleep(2);
}
