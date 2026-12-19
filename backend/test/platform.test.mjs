// Integration and security tests: real PostgreSQL, real SMTP (a local sink).
//   TEST_DATABASE_URL=postgres://... npm test
// The test database is wiped and rebuilt. Never point this at production.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { SMTPServer } from 'smtp-server';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) throw new Error('Set TEST_DATABASE_URL to an empty test database.');
const ADMIN_EMAIL = 'admin.test@example.com';
const ADMIN_PW = 'Admin-Test-Password-1';
const JWT_SECRET = crypto.randomBytes(32).toString('hex');

/* ---------- Local SMTP sink: every message the platform really sends ---------- */
const inbox = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ['STARTTLS'], logger: false,
  onData(stream, session, cb) {
    let raw = '';
    stream.on('data', (c) => { raw += c.toString(); });
    stream.on('end', () => {
      const text = raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
      inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), subject: (/^Subject: (.*)$/m.exec(raw) || [])[1] || '', text });
      cb();
    });
  }
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));

Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: DB, JWT_SECRET,
  DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), BLIND_INDEX_KEY: crypto.randomBytes(32).toString('base64'),
  ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, ADMIN_REQUIRE_MFA: 'true',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false', MAIL_FROM: 'Rahini <noreply@example.com>',
  API_PUBLIC_URL: 'http://test.local', RATE_LIMIT_MULTIPLIER: '1', REFERRAL_CODES_ENABLED: 'true'
});

const raw = new pg.Pool({ connectionString: DB, max: 3 });
await raw.query('drop schema public cascade; create schema public;');

const { migrate } = await import('../src/db.js');
const { runBackfills } = await import('../src/backfill.js');
const { bootstrapAdmin } = await import('../src/admin.js');
const { createApp } = await import('../src/app.js');
const { startWorker, stopWorker } = await import('../src/jobs.js');
const { listenForKeyChanges } = await import('../src/apiKeys.js');
const { codeFor } = await import('../src/totp.js');
const { pool } = await import('../src/db.js');

let base, server, keyListener;
const studentBodies = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { token, body, headers = {}, raw: rawBody = false, form } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: 'manual',
    headers: { ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  if (!rawBody) { try { data = JSON.parse(buf.toString()); } catch { data = buf.toString(); } }
  return { status: res.status, headers: res.headers, data, buf, text: buf.toString() };
}
const asStudent = async (...a) => { const r = await call(...a); studentBodies.push(r.text); return r; };
async function waitForMail(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const m = inbox.find(pred);
    if (m) return m;
    await sleep(100);
  }
  return null;
}
const sys = async (sql, params) => {
  const c = await raw.connect();
  try { await c.query('begin'); await c.query("select set_config('app.ctx','system',true)"); const r = await c.query(sql, params); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
};
const linkFrom = (mail, path) => new RegExp(`http://test\\.local(${path}\\?token=[A-Za-z0-9_-]+)`).exec(mail.text)?.[1];

let n = 0;
const person = (label, extra = {}) => {
  n += 1;
  return { fullName: `${label} Kumar`, email: `${label.toLowerCase()}.${n}.${Date.now()}@example.com`, mobile: `9${String(100000000 + n * 7919 + (Date.now() % 100000)).slice(-9)}`, courseId: 'dmlt', password: 'Student123', ...extra };
};

before(async () => {
  await migrate();
  await runBackfills();
  await bootstrapAdmin();
  keyListener = await listenForKeyChanges();
  await startWorker();
  await new Promise((r) => { server = createApp().listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await stopWorker();
  await keyListener.end().catch(() => {});
  await pool.end();
  await raw.end();
  smtp.close();
  setTimeout(() => process.exit(0), 200).unref();
});

/* ======================= shared state across tests ======================= */
const S = {};

test('registration: account, Argon2id hash, encrypted phone, verification and welcome emails', async () => {
  S.A = person('Asha');
  const r = await asStudent('POST', '/api/auth/register', { body: S.A });
  assert.equal(r.status, 201, r.text);
  assert.ok(r.data.accessToken && r.data.refreshToken);
  assert.match(r.data.user.studentId, /^RPMC-\d{4}-\d{4}$/);
  assert.match(r.data.user.referralCode, /^[A-Z2-9]{7}$/);
  assert.equal(r.data.user.referralLink, `http://test.local/r/${r.data.user.referralCode}`);
  assert.equal(r.data.user.emailVerified, false);
  S.A.id = r.data.user.id; S.A.code = r.data.user.referralCode; S.A.studentId = r.data.user.studentId;
  S.A.access = r.data.accessToken; S.A.refresh = r.data.refreshToken;

  const row = (await sys('select password_hash, mobile, mobile_enc, mobile_bidx from users where id = $1', [S.A.id])).rows[0];
  assert.ok(row.password_hash.startsWith('$argon2id$'), 'Argon2id');
  assert.equal(row.mobile, null, 'no readable phone');
  assert.ok(row.mobile_enc && !row.mobile_enc.includes(S.A.mobile.slice(-6)), 'phone encrypted');

  const verify = await waitForMail((m) => m.to.includes(S.A.email) && /Confirm your email/.test(m.subject));
  assert.ok(verify, 'verification email delivered over SMTP');
  assert.ok(await waitForMail((m) => m.to.includes(S.A.email) && /Welcome/.test(m.subject)), 'welcome email');
  const page = await call('GET', linkFrom(verify, '/verify-email'));
  assert.equal(page.status, 200);
  assert.match(page.text, /Email confirmed/);
  const me = await asStudent('GET', '/api/me', { token: S.A.access });
  assert.equal(me.data.user.emailVerified, true);
});

test('registration: duplicates, bad input and the reserved admin email are refused', async () => {
  assert.equal((await asStudent('POST', '/api/auth/register', { body: { ...person('Dup'), email: S.A.email } })).status, 409);
  assert.equal((await asStudent('POST', '/api/auth/register', { body: { ...person('Dup2'), mobile: S.A.mobile } })).status, 409, 'same phone');
  assert.equal((await asStudent('POST', '/api/auth/register', { body: { ...person('Dup3'), mobile: `+91 ${S.A.mobile}` } })).status, 409, 'same phone, other format');
  assert.equal((await asStudent('POST', '/api/auth/register', { body: { ...person('Adm'), email: ADMIN_EMAIL.toUpperCase() } })).status, 409);
  assert.equal((await asStudent('POST', '/api/auth/register', { body: { ...person('Weak'), password: 'short' } })).status, 400);
  assert.equal((await asStudent('POST', '/api/auth/register', { body: { ...person('Bad'), referralCode: 'NOPE999' } })).status, 400);
});

test('concurrency: 10 simultaneous sign-ups with one email create exactly one account', async () => {
  const p = person('Race');
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => call('POST', '/api/auth/register', { body: { ...p, mobile: `8${String(700000000 + i)}` } })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 9);
  const { rows } = await sys('select count(*)::int as n from users where email = $1', [p.email]);
  assert.equal(rows[0].n, 1);
});

test('referrals: 15 simultaneous sign-ups with one code; counts stay exact', async () => {
  const friends = Array.from({ length: 15 }, () => person('Friend', { referralCode: S.A.code }));
  const results = await Promise.all(friends.map((f) => call('POST', '/api/auth/register', { body: f })));
  assert.deepEqual(results.map((r) => r.status), Array(15).fill(201));
  S.friendIds = results.map((r) => r.data.user.id);
  S.B = { ...friends[0], id: results[0].data.user.id, access: results[0].data.accessToken };
  const c = (await sys('select count(*)::int as n from referral_registrations where referrer_id = $1', [S.A.id])).rows[0].n;
  assert.equal(c, 15);
  assert.ok(await waitForMail((m) => m.to.includes(S.A.email) && /Your referral has registered/.test(m.subject)), 'referrer told');
});

test('referrals: one assignment per student, no self-referral, no duplicate leads', async () => {
  await assert.rejects(sys(`insert into referral_registrations (referee_id, referrer_id) values ($1, $2)`, [S.B.id, S.A.id]), /unique|duplicate/i);
  await assert.rejects(sys(`insert into referral_registrations (referee_id, referrer_id) values ($1, $1)`, [S.A.id]), /check|no_self/i);
  const self = await asStudent('POST', '/api/referrals', { token: S.A.access, body: { friendName: 'Me Again', friendMobile: S.A.mobile, courseId: 'dmlt' } });
  assert.equal(self.status, 400);
  S.leadFriend = person('Lead');
  const l1 = await asStudent('POST', '/api/referrals', { token: S.A.access, body: { friendName: S.leadFriend.fullName, friendMobile: S.leadFriend.mobile, friendEmail: S.leadFriend.email, courseId: 'otat' } });
  assert.equal(l1.status, 201, l1.text);
  assert.ok(!('friendMobile' in l1.data.referral), 'no contact echo in the stored record');
  const l2 = await call('POST', '/api/referrals', { token: S.B.access, body: { friendName: 'Someone', friendMobile: S.leadFriend.mobile, courseId: 'otat' } });
  assert.equal(l2.status, 409, 'second referral of the same person');
  const registered = await call('POST', '/api/referrals', { token: S.B.access, body: { friendName: 'Asha', friendMobile: S.A.mobile, courseId: 'otat' } });
  assert.equal(registered.status, 409, 'already a student');
  const leadRow = (await sys('select friend_mobile, friend_mobile_enc from referrals where id = $1', [l1.data.referral.id])).rows[0];
  assert.equal(leadRow.friend_mobile, null);
  assert.ok(leadRow.friend_mobile_enc);
});

test('referrals: a lead who registers without a code is linked automatically', async () => {
  const r = await call('POST', '/api/auth/register', { body: S.leadFriend });
  assert.equal(r.status, 201, r.text);
  const row = (await sys('select referrer_id, source, lead_id from referral_registrations where referee_id = $1', [r.data.user.id])).rows[0];
  assert.equal(row.referrer_id, S.A.id);
  assert.equal(row.source, 'lead_match');
  const lead = (await sys('select status, registered_user_id from referrals where id = $1', [row.lead_id])).rows[0];
  assert.equal(lead.status, 'registered');
  const mine = await asStudent('GET', '/api/me/referrals', { token: S.A.access });
  assert.equal(mine.data.summary.total, 16);
  assert.ok(mine.data.items.every((i) => Object.keys(i).sort().join() === 'firstName,id,registeredAt,status'), 'first name and status only');
});

test('idempotency: a retried sign-up with the same key returns the first result', async () => {
  const p = person('Retry');
  const key = crypto.randomUUID();
  const a = await call('POST', '/api/auth/register', { body: p, headers: { 'idempotency-key': key } });
  const b = await call('POST', '/api/auth/register', { body: p, headers: { 'idempotency-key': key } });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(b.headers.get('idempotent-replay'), 'true');
  assert.equal(a.data.user.id, b.data.user.id);
});

test('sessions: refresh rotates; a stolen old refresh token ends the session family', async () => {
  const r1 = await call('POST', '/api/auth/refresh', { body: { refreshToken: S.A.refresh } });
  assert.equal(r1.status, 200);
  assert.notEqual(r1.data.refreshToken, S.A.refresh);
  const quick = await call('POST', '/api/auth/refresh', { body: { refreshToken: S.A.refresh } });
  assert.equal(quick.status, 409, 'race within the grace window');
  await sys("update auth_sessions set rotated_at = now() - interval '1 minute' where rotated_at is not null");
  const stolen = await call('POST', '/api/auth/refresh', { body: { refreshToken: S.A.refresh } });
  assert.equal(stolen.status, 401);
  const victim = await call('POST', '/api/auth/refresh', { body: { refreshToken: r1.data.refreshToken } });
  assert.equal(victim.status, 401, 'whole family revoked');
  const login = await asStudent('POST', '/api/auth/login', { body: { email: S.A.email, password: S.A.password } });
  assert.equal(login.status, 200);
  S.A.access = login.data.accessToken; S.A.refresh = login.data.refreshToken;
});

test('sessions: a student stays signed in; each renewal extends the session', async () => {
  const p = person('Stay');
  const r = await call('POST', '/api/auth/register', { body: p });
  await sys("update auth_sessions set expires_at = now() + interval '2 days' where user_id = $1", [r.data.user.id]);
  const renewed = await call('POST', '/api/auth/refresh', { body: { refreshToken: r.data.refreshToken } });
  assert.equal(renewed.status, 200);
  const days = (new Date(renewed.data.refreshExpiresAt) - Date.now()) / 86400000;
  assert.ok(days > 360, `renewed for ${days.toFixed(0)} days`);
});

test('login: same answer for unknown email and wrong password; lockout after 5 failures', async () => {
  const wrong = await call('POST', '/api/auth/login', { body: { email: S.B.email, password: 'Wrong12345' } });
  const unknown = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'Wrong12345' } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.data, unknown.data, 'no account enumeration');
  for (let i = 0; i < 4; i++) await call('POST', '/api/auth/login', { body: { email: S.B.email, password: 'Wrong12345' } });
  for (let i = 0; i < 4; i++) await call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'Wrong12345' } });
  const lockedReal = await call('POST', '/api/auth/login', { body: { email: S.B.email, password: S.B.password } });
  const lockedFake = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'x' } });
  assert.equal(lockedReal.status, 429, 'correct password still refused while locked');
  assert.equal(lockedFake.status, 429, 'unknown emails lock the same way');
  await sys('delete from login_throttle');
});

test('password recovery: real email, single-use 15-minute link, cooldown, sessions ended, confirmation email', async () => {
  const before = inbox.length;
  const f1 = await call('POST', '/api/auth/forgot', { body: { email: S.B.email } });
  const f2 = await call('POST', '/api/auth/forgot', { body: { email: 'nobody@example.com' } });
  assert.deepEqual(f1.data, f2.data, 'same answer either way');
  const mail = await waitForMail((m) => m.to.includes(S.B.email) && /Reset your password/.test(m.subject));
  assert.ok(mail, 'reset email delivered');
  await call('POST', '/api/auth/forgot', { body: { email: S.B.email } }); // inside the 60 s cooldown
  await sleep(1500);
  assert.equal(inbox.filter((m, i) => i >= before && m.to.includes(S.B.email) && /Reset/.test(m.subject)).length, 1, 'cooldown: one email');

  const link = linkFrom(mail, '/reset-password');
  const form = await call('GET', link);
  assert.equal(form.status, 200);
  assert.match(form.text, /Choose a new password/);
  assert.match(form.headers.get('content-security-policy'), /script-src 'nonce-/);
  const token = new URL(`http://x${link}`).searchParams.get('token');
  const mismatch = await call('POST', '/reset-password', { form: { token, password: 'NewPass123', confirm: 'Other123' } });
  assert.equal(mismatch.status, 400);
  const done = await call('POST', '/reset-password', { form: { token, password: 'NewPass123', confirm: 'NewPass123' } });
  assert.equal(done.status, 200);
  assert.match(done.text, /Password changed/);
  assert.equal((await call('GET', '/api/me', { token: S.B.access })).status, 401, 'old access token ended');
  const reuse = await call('POST', '/api/auth/reset-password', { body: { token, password: 'Again12345' } });
  assert.equal(reuse.status, 400, 'link works once');
  assert.ok(await waitForMail((m) => m.to.includes(S.B.email) && /password was changed/.test(m.subject)), 'confirmation email');
  S.B.password = 'NewPass123';
  const login = await call('POST', '/api/auth/login', { body: { email: S.B.email, password: 'NewPass123' } });
  assert.equal(login.status, 200);
  S.B.access = login.data.accessToken;

  await sys("update users set reset_requested_at = null where email = $1", [S.B.email]);
  await call('POST', '/api/auth/forgot', { body: { email: S.B.email } });
  const m2 = await waitForMail((m) => m.to.includes(S.B.email) && /Reset/.test(m.subject) && !m.text.includes(token));
  const t2 = new URL(`http://x${linkFrom(m2, '/reset-password')}`).searchParams.get('token');
  await sys("update email_tokens set expires_at = now() - interval '1 second' where purpose = 'reset' and used_at is null");
  const expired = await call('POST', '/api/auth/reset-password', { body: { token: t2, password: 'Late12345' } });
  assert.equal(expired.status, 400);
  assert.match(expired.data.error, /expired/);
});

test('legacy bcrypt hashes still work and are upgraded to Argon2id', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const p = person('Legacy');
  const r = await call('POST', '/api/auth/register', { body: p });
  await sys('update users set password_hash = $2 where id = $1', [r.data.user.id, await bcrypt.hash('Legacy123', 10)]);
  const login = await call('POST', '/api/auth/login', { body: { email: p.email, password: 'Legacy123' } });
  assert.equal(login.status, 200);
  const h = (await sys('select password_hash from users where id = $1', [r.data.user.id])).rows[0].password_hash;
  assert.ok(h.startsWith('$argon2id$'));
});

test('administrator: two-factor required, then admin-only data', async () => {
  const l1 = await call('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PW } });
  assert.equal(l1.status, 200);
  assert.equal(l1.data.user.mfaSetupRequired, true);
  const blocked = await call('GET', '/api/admin/students', { token: l1.data.accessToken });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'mfa_setup_required');
  const setup = await call('POST', '/api/admin/mfa/setup', { token: l1.data.accessToken });
  assert.equal(setup.status, 200);
  assert.match(setup.data.otpauthUri, /^otpauth:\/\/totp\//);
  const enable = await call('POST', '/api/admin/mfa/enable', { token: l1.data.accessToken, body: { code: codeFor(setup.data.secret) } });
  assert.equal(enable.status, 200, enable.text);
  S.adminSecret = setup.data.secret;

  const l2 = await call('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PW } });
  assert.equal(l2.data.mfaRequired, true);
  assert.ok(!l2.data.accessToken, 'no session before the second factor');
  const badCode = await call('POST', '/api/auth/mfa', { body: { mfaToken: l2.data.mfaToken, code: '000000' } });
  assert.equal(badCode.status, 401);
  const next = codeFor(S.adminSecret, Date.now() + 30000); // next step: the enable step's code is spent
  const ok = await call('POST', '/api/auth/mfa', { body: { mfaToken: l2.data.mfaToken, code: next } });
  assert.equal(ok.status, 200, ok.text);
  S.admin = ok.data.accessToken;
  const replay = await call('POST', '/api/auth/mfa', { body: { mfaToken: l2.data.mfaToken, code: next } });
  assert.equal(replay.status, 401, 'a code works once');
});

test('Table 1: server-side search, sort, filter and pagination with referral counts', async () => {
  const page1 = await call('GET', '/api/admin/students?pageSize=5&page=1', { token: S.admin });
  assert.equal(page1.status, 200);
  assert.equal(page1.data.items.length, 5);
  assert.ok(page1.data.total >= 19);
  assert.equal(page1.data.items[0].serial, 1);
  const page2 = await call('GET', '/api/admin/students?pageSize=5&page=2', { token: S.admin });
  assert.equal(page2.data.items[0].serial, 6);
  assert.ok(!page2.data.items.some((x) => page1.data.items.find((y) => y.id === x.id)), 'no overlap');
  const byPhone = await call('GET', `/api/admin/students?q=${encodeURIComponent(`+91 ${S.A.mobile}`)}`, { token: S.admin });
  assert.equal(byPhone.data.total, 1, 'exact phone search on encrypted data');
  const a = byPhone.data.items[0];
  assert.equal(a.phone, S.A.mobile);
  assert.equal(a.totalReferred, 16);
  assert.equal(a.pendingReferrals, 16);
  assert.equal(a.successfulReferrals, 0);
  assert.equal(a.referralLink, `http://test.local/r/${S.A.code}`);
  const top = await call('GET', '/api/admin/students?sort=total&dir=desc&pageSize=1', { token: S.admin });
  assert.equal(top.data.items[0].id, S.A.id);
  const byName = await call('GET', '/api/admin/students?q=asha', { token: S.admin });
  assert.ok(byName.data.items.some((x) => x.id === S.A.id));
  const unverified = await call('GET', '/api/admin/students?verified=no&pageSize=100', { token: S.admin });
  assert.ok(!unverified.data.items.some((x) => x.id === S.A.id));
});

test('Table 2: filters, referrer drill-down, approve and reject with emails and audit', async () => {
  const all = await call('GET', `/api/admin/referral-registrations?referrerId=${S.A.id}&pageSize=100`, { token: S.admin });
  assert.equal(all.data.total, 16);
  const row = all.data.items.find((x) => x.studentUserId === S.B.id);
  assert.equal(row.referredByName, S.A.fullName);
  assert.equal(row.referrerEmail, S.A.email);
  assert.equal(row.referrerPhone, S.A.mobile);
  assert.equal(row.referralCodeUsed, S.A.code);
  assert.equal(row.referralStatus, 'pending');
  const ap = await call('POST', `/api/admin/referral-registrations/${row.id}/approve`, { token: S.admin });
  assert.equal(ap.status, 200);
  assert.equal((await call('POST', `/api/admin/referral-registrations/${row.id}/approve`, { token: S.admin })).status, 409);
  const other = all.data.items.find((x) => x.studentUserId !== S.B.id);
  assert.equal((await call('POST', `/api/admin/referral-registrations/${other.id}/reject`, { token: S.admin, body: { note: 'Did not join' } })).status, 200);
  assert.ok(await waitForMail((m) => m.to.includes(S.A.email) && /Referral approved/.test(m.subject)));
  assert.ok(await waitForMail((m) => m.to.includes(S.A.email) && /Referral update/.test(m.subject)));
  const a = (await call('GET', `/api/admin/students?q=${S.A.studentId}`, { token: S.admin })).data.items[0];
  assert.deepEqual([a.totalReferred, a.successfulReferrals, a.pendingReferrals], [16, 1, 14]);
  const pending = await call('GET', '/api/admin/referral-registrations?status=approved', { token: S.admin });
  assert.equal(pending.data.total, 1);
  const audit = await call('GET', '/api/admin/audit?action=referral_approved', { token: S.admin });
  assert.equal(audit.data.total, 1);
});

test('exports: CSV, Excel and PDF for the administrator only', async () => {
  const csv = await call('GET', '/api/admin/export/students.csv', { token: S.admin, raw: true });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.ok(csv.text.includes(S.A.email) && csv.text.includes(S.A.mobile));
  const xlsx = await call('GET', '/api/admin/export/referral-registrations.xlsx', { token: S.admin, raw: true });
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.buf.subarray(0, 2).toString(), 'PK');
  const pdf = await call('GET', '/api/admin/export/referral-registrations.pdf?status=pending', { token: S.admin, raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.subarray(0, 4).toString(), '%PDF');
  const link = await call('POST', '/api/admin/export-link', { token: S.admin, body: { table: 'students', format: 'csv', filters: { q: S.A.studentId } } });
  const path = new URL(link.data.url).pathname;
  const dl = await call('GET', path, { raw: true });
  assert.equal(dl.status, 200);
  assert.ok(dl.text.includes(S.A.email) && !dl.text.includes(S.B.email), 'filters applied');
  assert.equal((await call('GET', path, { raw: true })).status, 410, 'one use');
  assert.equal((await asStudent('POST', '/api/admin/export-link', { token: S.A.access, body: { table: 'students', format: 'csv' } })).status, 403);
  for (const p of ['/api/admin/export/students.csv', '/api/admin/export/students.xlsx', '/api/admin/export/leads.pdf']) {
    assert.equal((await asStudent('GET', p, { token: S.A.access })).status, 403);
  }
});

test('privacy: students and visitors are refused every admin route; forged tokens fail', async () => {
  const routes = ['/api/admin/students', '/api/admin/referral-registrations', '/api/admin/leads', '/api/admin/stats', '/api/admin/health',
    '/api/admin/audit', '/api/admin/logins', '/api/admin/jobs', '/api/admin/settings', '/api/admin/api-keys', '/api/admin/email/status',
    `/api/admin/referral-registrations?referrerId=${S.A.id}`, '/api/admin/students?scope=all', '/api/ADMIN/students', '/api/admin//students'];
  for (const p of routes) {
    assert.equal((await asStudent('GET', p, { token: S.A.access })).status, 403, `student ${p}`);
    assert.equal((await call('GET', p)).status, 401, `anonymous ${p}`);
  }
  assert.equal((await asStudent('POST', `/api/admin/students/${S.B.id}/reset-link`, { token: S.A.access })).status, 403);
  assert.equal((await asStudent('PATCH', '/api/admin/settings', { token: S.A.access, body: { referral_program_enabled: false } })).status, 403);
  const forged = jwt.sign({ sub: S.A.id, tv: 0, role: 'admin', isAdmin: true }, JWT_SECRET, { expiresIn: '5m' });
  assert.equal((await asStudent('GET', '/api/admin/students', { token: forged })).status, 403);
  const wrongKey = jwt.sign({ sub: S.A.id, tv: 0 }, 'guess', { expiresIn: '5m' });
  assert.equal((await asStudent('GET', '/api/me', { token: wrongKey })).status, 401);
  const head = Buffer.from('{"alg":"none"}').toString('base64url');
  const body = Buffer.from(JSON.stringify({ sub: S.A.id, tv: 0 })).toString('base64url');
  assert.equal((await asStudent('GET', '/api/me', { token: `${head}.${body}.` })).status, 401);
  await sys("update users set role = 'admin' where id = $1", [S.B.id]);
  const { invalidateUser } = await import('../src/authz.js');
  invalidateUser(S.B.id);
  assert.equal((await call('GET', '/api/admin/students', { token: S.B.access })).status, 403, 'admin role on another email gets nothing');
  await sys("update users set role = 'student' where id = $1", [S.B.id]);
  invalidateUser(S.B.id);
});

test('privacy: no student response contained another student or admin data', async () => {
  // studentBodies = every response to student A, plus refused sign-ups (which echo nothing).
  const { decrypt } = await import('../src/crypto.js');
  const rows = (await sys('select email, mobile_enc from users where id <> $1', [S.A.id])).rows;
  // A typed the lead's name and number into the referral form, so those may come back to A.
  const typedByA = new Set([S.leadFriend.email, S.leadFriend.mobile]);
  const secrets = rows.flatMap((r) => [r.email, r.mobile_enc ? decrypt(r.mobile_enc) : null]).filter((v) => v && !typedByA.has(v));
  const blob = studentBodies.join('\n').toLowerCase();
  assert.ok(secrets.length > 30, 'checked many values');
  assert.deepEqual(secrets.filter((v) => blob.includes(String(v).toLowerCase())), []);
});

test('database: row-level security limits a student context to its own rows', async () => {
  const c = await raw.connect();
  try {
    await c.query('begin');
    const su = (await c.query('select rolsuper or rolbypassrls as b from pg_roles where rolname = current_user')).rows[0].b;
    if (su) await c.query('set local role rahini_rls');
    await c.query("select set_config('app.ctx','student',true), set_config('app.user_id',$1,true)", [S.A.id]);
    assert.equal((await c.query('select id from users')).rows.length, 1);
    const regs = (await c.query('select referrer_id, referee_id from referral_registrations')).rows;
    assert.ok(regs.length > 0 && regs.every((r) => r.referrer_id === S.A.id || r.referee_id === S.A.id));
    for (const t of ['audit_log', 'login_events', 'jobs', 'api_keys', 'email_tokens', 'app_settings', 'metrics_minute']) {
      assert.equal((await c.query(`select 1 from ${t}`)).rows.length, 0, t);
    }
    await assert.rejects(c.query("update referral_registrations set status = 'approved'").then(async (r) => { if (r.rowCount === 0) throw new Error('row-level security: nothing updated'); }));
    await c.query('rollback');
    await c.query('begin');
    if (su) await c.query('set local role rahini_rls');
    await c.query("select set_config('app.ctx','public',true)");
    assert.equal((await c.query('select 1 from users')).rows.length, 0);
    await c.query('rollback');
  } finally { c.release(); }
});

test('API keys: shown once, scoped, rate-limited, revoked instantly, emergency revoke-all', async () => {
  const created = await call('POST', '/api/admin/api-keys', { token: S.admin, body: { name: 'Website form', scopes: ['stats:read', 'students:read'], expiresDays: 30 } });
  assert.equal(created.status, 201);
  assert.match(created.data.key, /^rk_live_\w{8}_\w{36}$/);
  const list = await call('GET', '/api/admin/api-keys', { token: S.admin });
  assert.ok(!list.text.includes(created.data.key), 'never listed again');
  const k = created.data.key;
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { authorization: `Bearer ${k}` } })).status, 200);
  const st = await call('GET', '/api/v1/service/students?pageSize=50', { headers: { 'x-api-key': k } });
  assert.equal(st.status, 200);
  assert.ok(!st.text.includes(S.A.email) && !st.text.includes(S.A.mobile), 'contacts masked for integrations');
  assert.equal((await call('POST', '/api/v1/service/leads', { headers: { 'x-api-key': k }, body: {} })).status, 403, 'scope');
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { 'x-api-key': k.slice(0, -1) + (k.at(-1) === 'a' ? 'b' : 'a') } })).status, 401);
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { 'x-api-key': 'rk_live_xxx' } })).status, 401);
  assert.equal((await call('DELETE', `/api/admin/api-keys/${created.data.id}`, { token: S.admin })).status, 200);
  await sleep(150);
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { 'x-api-key': k } })).status, 401, 'revoked at once');
  const k2 = await call('POST', '/api/admin/api-keys', { token: S.admin, body: { name: 'Reports', scopes: ['stats:read'] } });
  const rot = await call('POST', `/api/admin/api-keys/${k2.data.id}/rotate`, { token: S.admin, body: { graceHours: 0 } });
  assert.equal(rot.status, 201);
  await sleep(150);
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { 'x-api-key': k2.data.key } })).status, 401, 'old key dead (no grace)');
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { 'x-api-key': rot.data.key } })).status, 200);
  assert.equal((await call('POST', '/api/admin/api-keys/revoke-all', { token: S.admin, body: {} })).status, 400, 'needs confirmation');
  const all = await call('POST', '/api/admin/api-keys/revoke-all', { token: S.admin, body: { confirm: 'REVOKE ALL' } });
  assert.ok(all.data.revoked >= 1);
  await sleep(150);
  assert.equal((await call('GET', '/api/v1/service/stats', { headers: { 'x-api-key': rot.data.key } })).status, 401);
  const raw = (await sys('select key_hash from api_keys where id = $1', [rot.data.id])).rows[0].key_hash;
  assert.equal(raw.length, 32, 'only a 32-byte hash stored');
});

test('suspension: a suspended student is signed out and cannot log in', async () => {
  const p = person('Suspend');
  const r = await call('POST', '/api/auth/register', { body: p });
  assert.equal((await call('PATCH', `/api/admin/students/${r.data.user.id}`, { token: S.admin, body: { status: 'suspended' } })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: r.data.accessToken })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: p.email, password: p.password } })).status, 403);
  assert.equal((await call('POST', '/api/auth/refresh', { body: { refreshToken: r.data.refreshToken } })).status, 401);
});

test('pause switch: students are blocked everywhere, the administrator keeps access, nothing is deleted', async () => {
  const before = (await sys("select count(*)::int as n from users")).rows[0].n;
  assert.equal((await asStudent('PATCH', '/api/admin/settings', { token: S.A.access, body: { service_paused: true } })).status, 403, 'students cannot pause');
  const on = await call('PATCH', '/api/admin/settings', { token: S.admin, body: { service_paused: true, service_paused_message: 'Paused for renewal. Contact the office.' } });
  assert.equal(on.status, 200);
  const me = await call('GET', '/api/me', { token: S.A.access });
  assert.equal(me.status, 503);
  assert.equal(me.data.code, 'service_paused');
  assert.equal(me.data.error, 'Paused for renewal. Contact the office.');
  assert.equal((await call('POST', '/api/auth/login', { body: { email: S.A.email, password: S.A.password } })).status, 503);
  assert.equal((await call('POST', '/api/auth/register', { body: person('Paused') })).status, 503);
  assert.equal((await call('POST', '/api/auth/forgot', { body: { email: S.A.email } })).status, 503);
  assert.equal((await call('GET', `/r/${S.A.code}`)).status, 503);
  // The administrator still works, including logging in again.
  assert.equal((await call('GET', '/api/admin/students?pageSize=5', { token: S.admin })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: S.admin })).status, 200);
  const l = await call('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PW } });
  assert.ok(l.status === 200 && l.data.mfaRequired);
  const off = await call('PATCH', '/api/admin/settings', { token: S.admin, body: { service_paused: false } });
  assert.equal(off.status, 200);
  assert.equal((await call('GET', '/api/me', { token: S.A.access })).status, 200, 'resumed at once');
  assert.equal((await sys("select count(*)::int as n from users")).rows[0].n, before, 'no data removed');
  const audit = await call('GET', '/api/admin/audit?action=service_paused', { token: S.admin });
  assert.equal(audit.data.total, 1);
});

test('monitoring: finished minutes are stored and feed the 30-day totals', async () => {
  const { flushMetrics } = await import('../src/monitor.js');
  const realNow = Date.now;
  Date.now = () => realNow() + 61000; // the clock passes the minute boundary
  try { await flushMetrics(); } finally { Date.now = realNow; }
  const { rows } = await sys('select requests, p95_ms, active_users from metrics_minute order by ts desc limit 1');
  assert.ok(rows.length === 1 && rows[0].requests > 0 && rows[0].p95_ms > 0, JSON.stringify(rows));
  const h = await call('GET', '/api/admin/health', { token: S.admin });
  assert.ok(h.data.traffic30d.requests > 0, 'history no longer empty');
});

test('health and analytics report real measured values', async () => {
  const h = await call('GET', '/api/admin/health', { token: S.admin });
  assert.equal(h.status, 200);
  assert.ok(h.data.server.totalRequestsSinceStart > 50);
  assert.ok(h.data.database.sizeMb > 0);
  assert.ok(h.data.email.smtpConfigured);
  assert.ok(h.data.email.sent_24h > 5, 'counts real deliveries');
  const s = await call('GET', '/api/admin/stats', { token: S.admin });
  assert.ok(s.data.students >= 19);
  assert.equal(s.data.daily.length, 30);
  assert.equal(s.data.topReferrers[0].studentId, S.A.studentId);
  assert.equal((await call('GET', '/api/health/ready')).data.database, 'up');
});

test('email: SMTP failures retry with backoff, then fail; nothing is reported as sent', async () => {
  const { enqueueEmail } = await import('../src/jobs.js');
  const { withContext } = await import('../src/db.js');
  await withContext('system', null, (q) => enqueueEmail(q, 'no_such_template', 'x@example.com', {}));
  await sleep(2500);
  const job = (await sys("select status, attempts, last_error, run_at > now() as later from jobs where payload->>'template' = 'no_such_template'")).rows[0];
  assert.equal(job.status, 'queued');
  assert.equal(job.attempts, 1);
  assert.ok(job.later, 'retry scheduled with backoff');
  const logged = (await sys("select status from email_log where template = 'no_such_template'")).rows;
  assert.deepEqual(logged.map((r) => r.status), ['failed']);
});

test('rate limit: referral form stops at 20 an hour per student', async () => {
  let last;
  for (let i = 0; i < 21; i++) {
    last = await call('POST', '/api/referrals', { token: S.B.access, body: { friendName: `Friend ${i}`, friendMobile: `7${String(300000000 + i * 13)}`, courseId: 'dmlt' } });
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});
