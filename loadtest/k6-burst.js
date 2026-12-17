// Registration burst: BURST students submit the sign-up form at the same moment,
// half of them with the SAME referral code, each retried once with the same
// Idempotency-Key (a phone that lost its connection). Checks that nothing is
// lost or duplicated.
//   k6 run -e BASE=http://localhost:4000 -e BURST=300 -e RUN=$(date +%s) loadtest/k6-burst.js
import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://localhost:4000';
const BURST = Number(__ENV.BURST || 300);
const fx = JSON.parse(open('./fixtures.json'));
const created = new Counter('burst_registrations_created');
const replays = new Counter('burst_idempotent_replays');
const unexpected = new Counter('unexpected_errors');

export const options = {
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  scenarios: { burst: { executor: 'per-vu-iterations', vus: BURST, iterations: 1, maxDuration: '3m' } },
  thresholds: { unexpected_errors: ['count<1'] }
};

export default function () {
  const vu = exec.vu.idInTest;
  const id = `${__ENV.RUN || fx.runId}-burst-${vu}`;
  const body = JSON.stringify({
    fullName: `Burst Student ${vu}`, email: `burst-${id}@loadtest.invalid`, mobile: `9${String(500000000 + vu).padStart(9, '0')}`,
    courseId: 'otat', password: 'LoadTest123', referralCode: vu % 2 ? fx.codes[0] : fx.codes[vu % fx.codes.length]
  });
  const params = { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `burst-${id}` }, tags: { name: 'register' } };
  const r1 = http.post(`${BASE}/api/auth/register`, body, params);
  if (r1.status >= 500) unexpected.add(1);
  if (check(r1, { 'registered 201': (r) => r.status === 201 })) created.add(1);
  const r2 = http.post(`${BASE}/api/auth/register`, body, params); // retry with the same key
  if (r2.status >= 500) unexpected.add(1);
  if (check(r2, { 'retry replays the same account': (r) => r.status === 201 && r.headers['Idempotent-Replay'] === 'true' && r.json('user.id') === r1.json('user.id') })) replays.add(1);
  const r3 = http.post(`${BASE}/api/auth/forgot`, JSON.stringify({ email: `burst-${id}@loadtest.invalid` }), { headers: { 'Content-Type': 'application/json' }, tags: { name: 'forgot' } });
  check(r3, { 'forgot 200': (r) => r.status === 200 });
}
