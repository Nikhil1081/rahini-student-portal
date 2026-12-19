// Roles (SUPER_ADMIN, COLLEGE_OWNER, STUDENT), demonstration data, date
// filters, both tables, the owner dashboard and the FINAL REFERRAL REPORT.
// Real PostgreSQL and a local SMTP sink, like platform.test.mjs.
//   TEST_DATABASE_URL=postgres://... npm test      (the database is wiped)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { SMTPServer } from 'smtp-server';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) throw new Error('Set TEST_DATABASE_URL to an empty test database.');
const ADMIN_EMAIL = 'admin.roles@example.com';
const ADMIN_PW = 'Admin-Roles-Password-1';
const OWNER_EMAIL = 'owner.roles@example.com';

const inbox = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ['STARTTLS'], logger: false,
  onData(stream, session, cb) {
    let raw = '';
    stream.on('data', (c) => { raw += c.toString(); });
    stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), subject: (/^Subject: (.*)$/m.exec(raw) || [])[1] || '', text: raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=') }); cb(); });
  }
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));

Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: DB, JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), BLIND_INDEX_KEY: crypto.randomBytes(32).toString('base64'),
  ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, ADMIN_REQUIRE_MFA: 'true', OWNER_EMAIL, OWNER_NAME: 'Test Owner', OWNER_REQUIRE_MFA: 'false',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false', MAIL_FROM: 'Rahini <noreply@example.com>',
  API_PUBLIC_URL: 'http://test.local', RATE_LIMIT_MULTIPLIER: '1', REFERRAL_CODES_ENABLED: 'true'
});

// A stand-in website build, to test that the server serves it.
const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
const WEB = mkdtempSync('/tmp/rahini-web-');
writeFileSync(`${WEB}/index.html`, '<!doctype html><div id="root"></div><script src="/_expo/static/js/web/app.js" defer></script>');
mkdirSync(`${WEB}/_expo/static/js/web`, { recursive: true });
writeFileSync(`${WEB}/_expo/static/js/web/app.js`, 'console.log(1)');
process.env.WEB_DIR = WEB;

const raw = new pg.Pool({ connectionString: DB, max: 3 });
await raw.query('drop schema public cascade; create schema public;');

const { migrate, pool, withContext } = await import('../src/db.js');
const { runBackfills } = await import('../src/backfill.js');
const { bootstrapAdmin, bootstrapOwner } = await import('../src/admin.js');
const { createApp } = await import('../src/app.js');
const { startWorker, stopWorker } = await import('../src/jobs.js');
const { codeFor } = await import('../src/totp.js');
const { seedDemoData } = await import('../src/demo.js');
const { resolveRange, istDay } = await import('../src/dates.js');

let base, server;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(buf.toString()); } catch { data = buf.toString(); }
  return { status: res.status, headers: res.headers, data, buf, text: buf.toString() };
}
const local = (url) => url.replace('http://test.local', base);
async function waitForMail(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const m = inbox.find(pred); if (m) return m; await sleep(100); }
  return null;
}
const sys = async (sql, params) => {
  const c = await raw.connect();
  try { await c.query('begin'); await c.query("select set_config('app.ctx','system',true)"); const r = await c.query(sql, params); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
};

before(async () => {
  await migrate();
  await runBackfills();
  await bootstrapAdmin();
  await bootstrapOwner();
  await startWorker();
  await new Promise((r) => { server = createApp().listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await stopWorker();
  await pool.end();
  await raw.end();
  smtp.close();
  setTimeout(() => process.exit(0), 200).unref();
});

const S = {};

test('setup: a real student, the administrator (with two-factor) and the owner invitation', async () => {
  const r = await call('POST', '/api/auth/register', { body: { fullName: 'Real Student', email: 'real.student@example.com', mobile: '9876543210', courseId: 'dmlt', password: 'Student123' } });
  assert.equal(r.status, 201, r.text);
  S.student = { id: r.data.user.id, token: r.data.accessToken, code: r.data.user.referralCode };
  S.realBefore = (await sys('select id, full_name, email, mobile_enc, referral_code, status, created_at from users where id = $1', [S.student.id])).rows[0];

  const a = await call('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PW } });
  const setup = await call('POST', '/api/admin/mfa/setup', { token: a.data.accessToken });
  await call('POST', '/api/admin/mfa/enable', { token: a.data.accessToken, body: { code: codeFor(setup.data.secret) } });
  S.adminSecret = setup.data.secret;
  const a2 = await call('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PW } });
  const m = await call('POST', '/api/auth/mfa', { body: { mfaToken: a2.data.mfaToken, code: codeFor(S.adminSecret, Date.now() + 30000) } });
  assert.equal(m.status, 200, m.text);
  S.admin = m.data.accessToken;
  assert.equal(m.data.user.accessRole, 'SUPER_ADMIN');

  // Owner: created at start-up with no usable password, invitation emailed.
  const o = (await sys("select role, password_hash, must_change_password from users where email = $1", [OWNER_EMAIL])).rows[0];
  assert.equal(o.role, 'owner');
  assert.ok(o.password_hash.startsWith('!'), 'no password until the owner chooses one');
  const mail = await waitForMail((x) => x.to.includes(OWNER_EMAIL) && /management account/.test(x.subject));
  assert.ok(mail, 'invitation delivered over SMTP');
  const link = /http:\/\/test\.local\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(mail.text);
  assert.ok(link, 'single-use link in the email');
  assert.equal((await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: '!invited' } })).status, 401);
  const set = await call('POST', '/api/auth/reset-password', { body: { token: link[1], password: 'Owner-Private-Pass-9' } });
  assert.equal(set.status, 200, set.text);
  assert.equal((await call('POST', '/api/auth/reset-password', { body: { token: link[1], password: 'Another-Pass-99' } })).status, 400, 'link works once');
  const ol = await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: 'Owner-Private-Pass-9' } });
  assert.equal(ol.status, 200, ol.text);
  assert.equal(ol.data.user.accessRole, 'COLLEGE_OWNER', 'password set without losing the role');
  assert.equal(ol.data.user.isStaff, true);
  S.owner = ol.data.accessToken;
  S.ownerRefresh = ol.data.refreshToken;
});

test('demo data: exactly 30 + 300 = 330, 10 each, unique, dated correctly; re-running adds nothing', async () => {
  const jobsBefore = (await sys('select count(*)::int as n from jobs')).rows[0].n;
  const r = await call('POST', '/api/admin/demo-data', { token: S.admin });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.data.created, 330);
  assert.deepEqual(r.data.checks, { exactly30Existing: true, exactly300Referred: true, exactly10Each: true, total330: true, noDuplicates: true, referralsAfterReferrerRegistered: true, demoLinkedOnlyToDemo: true });
  const again = await seedDemoData();
  assert.equal(again.created, 0, 'idempotent');
  const c = (await sys(`select count(*) filter (where is_demo)::int as demo, count(distinct email) filter (where is_demo)::int as emails,
                               count(distinct student_id) filter (where is_demo)::int as ids from users`)).rows[0];
  assert.deepEqual(c, { demo: 330, emails: 330, ids: 330 });
  assert.equal((await sys(`select count(*)::int as n from users where is_demo and email not like '%@demo.example.%'`)).rows[0].n, 0, 'reserved domains only');
  assert.equal((await sys('select count(*)::int as n from referral_registrations where is_demo')).rows[0].n, 300);
  assert.equal((await sys('select count(*)::int as n from referral_registrations rr join users n on n.id = rr.referee_id where rr.is_demo and n.referred_by <> rr.referrer_id')).rows[0].n, 0, 'real foreign-key links agree');
  assert.equal((await sys("select count(*)::int as n from referral_registrations where is_demo and admission_status <> 'interested'")).rows[0].n, 0, 'all start as Interested');
  assert.equal((await sys('select count(*)::int as n from referral_registrations rr where is_demo and created_at > now()')).rows[0].n, 0, 'no future dates');
  assert.equal((await sys('select count(*)::int as n from jobs')).rows[0].n, jobsBefore, 'no notifications queued');
  const real = (await sys('select id, full_name, email, mobile_enc, referral_code, status, created_at from users where id = $1', [S.student.id])).rows[0];
  assert.deepEqual(real, S.realBefore, 'genuine record unchanged');
});

test('demo accounts cannot sign in, receive email or lend their referral codes', async () => {
  const d = (await sys("select email, referral_code from users where student_id = 'RPMC-DEMO-E001'")).rows[0];
  assert.equal((await call('POST', '/api/auth/login', { body: { email: d.email, password: '!demo-no-login' } })).status, 401);
  const jobs = (await sys('select count(*)::int as n from jobs')).rows[0].n;
  assert.equal((await call('POST', '/api/auth/forgot', { body: { email: d.email } })).status, 200);
  assert.equal((await sys('select count(*)::int as n from jobs')).rows[0].n, jobs, 'no reset email for a demo account');
  const reg = await call('POST', '/api/auth/register', { body: { fullName: 'Real Person', email: 'real.person2@example.com', mobile: '9876500001', courseId: 'dmlt', password: 'Student123', referralCode: d.referral_code } });
  assert.equal(reg.status, 400, 'demo code refused');
  assert.equal((await call('GET', `/r/${d.referral_code}`)).status, 404);
  assert.equal((await call('GET', `/api/referral-codes/${d.referral_code}`)).data.valid, false);
});

test('access control: owner, student and administrator boundaries (API and database)', async () => {
  for (const p of ['/api/admin/stats', '/api/admin/audit', '/api/admin/api-keys', '/api/admin/settings', '/api/admin/demo-data', '/api/admin/users', '/api/admin/health']) {
    assert.equal((await call('GET', p, { token: S.owner })).status, 403, `owner blocked from ${p}`);
  }
  assert.equal((await call('DELETE', '/api/admin/demo-data', { token: S.owner, body: { confirm: 'DELETE DEMO DATA' } })).status, 403);
  assert.equal((await call('PATCH', '/api/admin/students/' + S.student.id, { token: S.owner, body: { status: 'suspended' } })).status, 403);
  for (const p of ['/api/staff/dashboard', '/api/staff/existing-students', '/api/staff/referred-students', '/api/staff/reports', '/api/staff/permissions']) {
    assert.equal((await call('GET', p, { token: S.owner })).status, 200, `owner allowed ${p}`);
    assert.equal((await call('GET', p, { token: S.student.token })).status, 403, `student blocked from ${p}`);
    assert.equal((await call('GET', p)).status, 401);
  }
  assert.equal((await call('POST', '/api/staff/export-link', { token: S.student.token, body: { table: 'referred', format: 'csv' } })).status, 403);
  const perm = await call('GET', '/api/staff/permissions', { token: S.owner });
  assert.equal(perm.data.role, 'COLLEGE_OWNER');
  assert.ok(!perm.data.permissions.includes('manage_api_keys') && !perm.data.permissions.includes('view_audit'));

  // Database level: the owner context cannot delete, read secrets or the audit log, or change settings.
  const ownerId = (await sys('select id from users where email = $1', [OWNER_EMAIL])).rows[0].id;
  await withContext('owner', ownerId, async (q) => {
    assert.equal((await q('delete from users')).rowCount, 0, 'no deletes');
    assert.equal((await q('delete from referral_registrations')).rowCount, 0);
    assert.equal((await q('select * from api_keys')).rows.length, 0, 'no API keys');
    assert.equal((await q('select * from audit_log')).rows.length, 0, 'no audit log reads');
    assert.equal((await q('select * from auth_sessions')).rows.length, 0, 'no sessions');
    assert.equal((await q("update users set role = 'admin' where id <> $1", [ownerId])).rowCount, 0, 'cannot change others');
    assert.ok((await q('select count(*)::int as n from users')).rows[0].n > 300, 'reads its institution');
  });
  await assert.rejects(withContext('owner', ownerId, (q) => q("insert into app_settings (key, value) values ('x', 'true')")), /row-level security/);
  await assert.rejects(withContext('owner', ownerId, (q) => q("update users set role = 'admin' where email = $1", [OWNER_EMAIL])), /row-level security/, 'cannot promote itself');
  // Another institution's owner context sees nothing.
  await withContext('owner', ownerId, async (q) => {
    assert.equal((await q('select count(*)::int as n from users')).rows[0].n, 0, 'other institutions are invisible');
  }, '11111111-1111-1111-1111-111111111111');
  // Student context still sees only itself.
  await withContext('student', S.student.id, async (q) => {
    assert.equal((await q('select count(*)::int as n from users')).rows[0].n, 1);
    assert.equal((await q('select count(*)::int as n from referral_registrations where is_demo')).rows[0].n, 0);
  });
});

test('tables: Demo / Real / All switch, 30 referrers with exactly 10 each, server-side paging and sorting', async () => {
  const t1 = await call('GET', '/api/staff/existing-students?data=demo&pageSize=100&sort=total&dir=desc', { token: S.owner });
  assert.equal(t1.data.total, 30);
  assert.equal(t1.data.demoIncluded, true);
  assert.ok(t1.data.items.every((x) => x.totalReferrals === 10 && x.isDemo));
  const real = await call('GET', '/api/staff/existing-students', { token: S.owner });
  assert.equal(real.data.demoIncluded, false);
  assert.ok(real.data.items.every((x) => !x.isDemo));
  assert.ok(real.data.items.some((x) => x.id === S.student.id));
  const all = await call('GET', '/api/staff/existing-students?data=all&pageSize=5&page=2', { token: S.owner });
  assert.equal(all.data.total, 31);
  assert.equal(all.data.items.length, 5);
  assert.equal(all.data.items[0].serial, 6);

  const t2 = await call('GET', '/api/staff/referred-students?data=demo&pageSize=100&page=3', { token: S.owner });
  assert.equal(t2.data.total, 300);
  assert.equal(t2.data.items.length, 100);
  const one = t2.data.items[0];
  for (const k of ['studentId', 'name', 'email', 'phone', 'interestedCourse', 'referredBy', 'referrerStudentId', 'referrerEmail', 'referrerPhone', 'referralCodeUsed', 'referralAt', 'registeredAt', 'followUpDate', 'admissionStatus', 'remarks', 'updatedAt']) {
    assert.ok(one[k], `Table 2 has ${k}`);
  }
  assert.equal((await call('GET', '/api/staff/referred-students', { token: S.owner })).data.total, 0, 'demo excluded by default');

  S.referrer = t1.data.items[0];
  const detail = await call('GET', `/api/staff/existing-students/${S.referrer.id}`, { token: S.owner });
  assert.equal(detail.data.referred.length, 10);
  assert.ok(detail.data.referred.every((x) => x.referrerId === S.referrer.id));
  const byRef = await call('GET', `/api/staff/referred-students?data=demo&referrerId=${S.referrer.id}`, { token: S.owner });
  assert.equal(byRef.data.total, 10);

  const search = await call('GET', `/api/staff/referred-students?data=demo&q=${encodeURIComponent(one.phone)}`, { token: S.owner });
  assert.equal(search.data.total, 1, 'search by full phone number');
  assert.equal((await call('GET', `/api/staff/referred-students?data=demo&q=${one.studentId}`, { token: S.owner })).data.total, 1, 'by student ID');
  assert.equal((await call('GET', `/api/staff/existing-students?data=demo&q=${S.referrer.referralCode}`, { token: S.owner })).data.total, 1, 'by referral code');
  const sorted = await call('GET', '/api/staff/referred-students?data=demo&sort=followup&dir=asc&pageSize=50', { token: S.owner });
  const f = sorted.data.items.map((x) => x.followUpDate);
  assert.deepEqual(f, [...f].sort(), 'follow-up ascending');
});

test('date filters match the database in India Standard Time, for every preset and custom ranges', async () => {
  const count = async (r) => (await sys(`select count(*)::int as n from referral_registrations where is_demo
       and (created_at at time zone 'Asia/Kolkata')::date between $1::date and $2::date`, [r.from, r.to])).rows[0].n;
  for (const range of ['today', 'yesterday', 'last7', 'last15', 'last30', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year']) {
    const api = await call('GET', `/api/staff/referred-students?data=demo&range=${range}&pageSize=1`, { token: S.owner });
    assert.equal(api.data.total, await count(resolveRange(range)), range);
  }
  assert.ok((await call('GET', '/api/staff/referred-students?data=demo&range=today&pageSize=1', { token: S.owner })).data.total > 0, 'demo has referrals today');
  const custom = { from: '2026-10-01', to: '2026-11-15' };
  const c = await call('GET', `/api/staff/referred-students?data=demo&range=custom&from=${custom.from}&to=${custom.to}&pageSize=1`, { token: S.owner });
  assert.equal(c.data.total, await count(custom));
  const fu = await call('GET', `/api/staff/referred-students?data=demo&dateField=followup&range=custom&from=${istDay()}&to=${istDay()}&pageSize=100`, { token: S.owner });
  assert.ok(fu.data.items.every((x) => x.followUpDate === istDay()));
  const overdue = await call('GET', '/api/staff/referred-students?data=demo&followup=overdue&pageSize=100', { token: S.owner });
  assert.ok(overdue.data.total > 0 && overdue.data.items.every((x) => x.followUpState === 'overdue'));
  const t1 = await call('GET', '/api/staff/existing-students?data=demo&dateField=registration&range=last30', { token: S.owner });
  assert.equal(t1.data.total, 0, 'demo referrers registered months ago');
  const yr = await call('GET', '/api/staff/existing-students?data=demo&dateField=latest&range=this_year', { token: S.owner });
  assert.equal(yr.data.total, (await sys(`select count(distinct referrer_id)::int as n from referral_registrations where is_demo and extract(year from created_at at time zone 'Asia/Kolkata') = $1`, [Number(istDay().slice(0, 4))])).rows[0].n);
});

test('admission updates sync to both tables, the dashboard and live reports; audited; no email to demo', async () => {
  const before = await call('GET', '/api/staff/dashboard?data=demo', { token: S.owner });
  assert.equal(before.data.cards.totalExistingStudents, 30);
  assert.equal(before.data.cards.totalReferredStudents, 300);
  assert.equal(before.data.cards.interested, 300);
  const jobs = (await sys('select count(*)::int as n from jobs')).rows[0].n;
  const list = (await call('GET', `/api/staff/referred-students?data=demo&referrerId=${S.referrer.id}`, { token: S.owner })).data.items;
  const up = await call('PATCH', `/api/staff/referred-students/${list[0].id}`, { token: S.owner, body: { admissionStatus: 'admission_confirmed', followUpDate: istDay(), remarks: 'Fees paid' } });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.data.admissionStatus, 'admission_confirmed');
  assert.ok(up.data.admissionConfirmedAt, 'confirmation date set automatically');
  await call('PATCH', `/api/staff/referred-students/${list[1].id}`, { token: S.owner, body: { admissionStatus: 'counselling_scheduled' } });
  await call('PATCH', `/api/staff/referred-students/${list[2].id}`, { token: S.admin, body: { admissionStatus: 'rejected' } });
  assert.equal((await call('PATCH', `/api/staff/referred-students/${list[3].id}`, { token: S.owner, body: { admissionStatus: 'enrolled!' } })).status, 400);
  assert.equal((await call('PATCH', `/api/staff/referred-students/${list[3].id}`, { token: S.student.token, body: { admissionStatus: 'rejected' } })).status, 403);

  const t1 = (await call('GET', `/api/staff/existing-students/${S.referrer.id}`, { token: S.owner })).data.student;
  assert.equal(t1.confirmed, 1);
  assert.equal(t1.interested, 7);
  assert.equal(t1.conversion, 10);
  const after = (await call('GET', '/api/staff/dashboard?data=demo', { token: S.owner })).data;
  assert.equal(after.cards.confirmedAdmissions, 1);
  assert.equal(after.cards.contacted, 3);
  assert.equal(after.cards.rejectedAdmissions, 1);
  assert.equal(after.cards.conversionRate, Math.round((1 / 300) * 1000) / 10);
  assert.equal(after.charts.statusDistribution.find((s) => s.status === 'counselling_scheduled').count, 1);
  assert.equal(after.charts.funnel[4].count, 1);
  assert.equal(after.charts.topReferrers[0].id, S.referrer.id);
  assert.equal(after.cards.totalExistingStudents, 30, 'a confirmed referral stays in Table 2');
  assert.equal((await sys('select count(*)::int as n from jobs')).rows[0].n, jobs, 'no notifications for demo records');
  const aud = (await sys(`select count(*)::int as n from audit_log where action = 'admission_status_changed' and details->>'role' = 'COLLEGE_OWNER'`)).rows[0].n;
  assert.equal(aud, 2);
});

test('final referral report: edit, autosave, conflicts, review, approval, finalize, immutable snapshot, reopen, versions, restore', async () => {
  const c = await call('POST', '/api/staff/reports', { token: S.owner, body: { title: 'Owner review', range: 'custom', periodFrom: '2000-01-01', periodTo: istDay(), dataScope: 'demo' } });
  assert.equal(c.status, 201, c.text);
  assert.match(c.data.reportNo, /^RPT-\d{4}-\d{4}$/);
  S.report = c.data;
  const g = await call('GET', `/api/staff/reports/${S.report.id}`, { token: S.owner });
  assert.equal(g.data.data.summary.confirmedAdmissions, 1);
  assert.equal(g.data.data.containsDemo, true);
  const sw = g.data.data.studentWise.find((r) => r.id === S.referrer.id);
  assert.equal(sw.total, 10);
  assert.equal(sw.confirmed, 1);

  const auto = await call('PATCH', `/api/staff/reports/${S.report.id}`, { token: S.owner, body: { lockVersion: g.data.report.lockVersion, content: { observations: 'Good month', studentRemarks: { [S.referrer.id]: 'Excellent referrer' } } } });
  assert.equal(auto.status, 200, auto.text);
  const stale = await call('PATCH', `/api/staff/reports/${S.report.id}`, { token: S.admin, body: { lockVersion: g.data.report.lockVersion, content: { notes: 'late' } } });
  assert.equal(stale.status, 409, 'concurrent edit detected');
  const saved = await call('PATCH', `/api/staff/reports/${S.report.id}`, { token: S.admin, body: { mode: 'save', lockVersion: auto.data.report.lockVersion, content: { recommendations: 'Call overdue follow-ups first' } } });
  assert.equal(saved.status, 200);
  // Calculated statistics cannot be typed in: unknown fields are ignored.
  await call('PATCH', `/api/staff/reports/${S.report.id}`, { token: S.owner, body: { content: { summary: { confirmedAdmissions: 999 } } } });
  assert.equal((await call('GET', `/api/staff/reports/${S.report.id}`, { token: S.owner })).data.data.summary.confirmedAdmissions, 1);

  assert.equal((await call('POST', `/api/staff/reports/${S.report.id}/finalize`, { token: S.owner })).status, 409, 'cannot skip review');
  assert.equal((await call('POST', `/api/staff/reports/${S.report.id}/submit`, { token: S.owner })).data.report.status, 'under_review');
  const ap = await call('POST', `/api/staff/reports/${S.report.id}/approve`, { token: S.owner });
  assert.equal(ap.data.report.status, 'approved');
  assert.match(ap.data.report.approvedBy, /College Owner/);
  const fin = await call('POST', `/api/staff/reports/${S.report.id}/finalize`, { token: S.admin });
  assert.equal(fin.data.report.status, 'finalized');
  assert.equal((await call('PATCH', `/api/staff/reports/${S.report.id}`, { token: S.owner, body: { content: { notes: 'x' } } })).status, 409, 'finalized is locked');

  // Changing the underlying record later does not change the finalized report.
  const list = (await call('GET', `/api/staff/referred-students?data=demo&referrerId=${S.referrer.id}&admission=interested`, { token: S.owner })).data.items;
  await call('PATCH', `/api/staff/referred-students/${list[0].id}`, { token: S.owner, body: { admissionStatus: 'admission_confirmed' } });
  const frozen = await call('GET', `/api/staff/reports/${S.report.id}`, { token: S.owner });
  assert.equal(frozen.data.frozen, true);
  assert.equal(frozen.data.data.summary.confirmedAdmissions, 1, 'snapshot unchanged');
  await assert.rejects(sys('update referral_report_versions set content = \'{}\' where report_id = $1', [S.report.id]), /immutable/);
  await assert.rejects(sys('delete from referral_report_history where report_id = $1', [S.report.id]), /immutable/);

  assert.equal((await call('POST', `/api/staff/reports/${S.report.id}/reopen`, { token: S.owner, body: { reason: 'Add the January intake', password: 'wrong' } })).status, 403, 'password needed');
  assert.equal((await call('POST', `/api/staff/reports/${S.report.id}/reopen`, { token: S.owner, body: { reason: 'x', password: 'Owner-Private-Pass-9' } })).status, 400, 'reason needed');
  const ro = await call('POST', `/api/staff/reports/${S.report.id}/reopen`, { token: S.owner, body: { reason: 'Add the January intake', password: 'Owner-Private-Pass-9' } });
  assert.equal(ro.status, 200, ro.text);
  assert.equal(ro.data.report.status, 'draft');
  assert.equal(ro.data.report.version, 2);
  assert.equal((await call('GET', `/api/staff/reports/${S.report.id}`, { token: S.owner })).data.data.summary.confirmedAdmissions, 2, 'reopened draft is live again');

  const vs = (await call('GET', `/api/staff/reports/${S.report.id}/versions`, { token: S.owner })).data.items;
  assert.deepEqual(vs.map((v) => v.label), ['Reopened', 'Finalized', 'Approved', 'Submitted for review', 'Saved draft']);
  const finV = vs.find((v) => v.label === 'Finalized');
  assert.equal(finV.frozen, true);
  assert.equal((await call('GET', `/api/staff/reports/${S.report.id}/versions/${finV.id}`, { token: S.owner })).data.data.summary.confirmedAdmissions, 1);
  await call('PATCH', `/api/staff/reports/${S.report.id}`, { token: S.owner, body: { content: { observations: 'changed my mind' } } });
  const savedV = vs.find((v) => v.label === 'Saved draft');
  const rs = await call('POST', `/api/staff/reports/${S.report.id}/versions/${savedV.id}/restore`, { token: S.owner });
  assert.equal(rs.status, 200);
  assert.equal(rs.data.report.content.observations, 'Good month');
  const hist = (await call('GET', `/api/staff/reports/${S.report.id}/history`, { token: S.owner })).data.items.map((h) => h.action);
  for (const a of ['created', 'autosaved', 'saved', 'submit', 'approve', 'finalize', 'reopen', 'restored']) assert.ok(hist.includes(a), `history has ${a}`);
});

test('exports: PDF, Excel, CSV and print, with demo watermark; single-use links; downloads audited', async () => {
  for (const [format, check] of [['pdf', (b) => b.subarray(0, 4).toString() === '%PDF'], ['xlsx', (b) => b.subarray(0, 2).toString() === 'PK'],
    ['csv', (b) => b.toString().includes('DEMO DATA — NOT FOR OFFICIAL USE') && b.toString().includes('DETAILED REFERRAL REPORT')],
    ['print', (b) => b.toString().includes('FINAL REFERRAL REPORT') && b.toString().includes('DEMO DATA')]]) {
    const l = await call('POST', `/api/staff/reports/${S.report.id}/export-link`, { token: S.owner, body: { format } });
    assert.equal(l.status, 200, l.text);
    const r = await call('GET', local(l.data.url).replace(base, ''));
    assert.equal(r.status, 200, `${format}: ${r.text.slice(0, 200)}`);
    assert.ok(check(r.buf), `${format} content`);
    assert.equal((await call('GET', local(l.data.url).replace(base, ''))).status, 410, 'link works once');
  }
  const pdf = await call('POST', `/api/staff/reports/${S.report.id}/export-link`, { token: S.owner, body: { format: 'pdf' } });
  const body = (await call('GET', local(pdf.data.url).replace(base, ''))).buf.toString('latin1');
  assert.ok(/\/Count (\d+)/.test(body) && Number(/\/Count (\d+)/.exec(body)[1]) >= 6, 'multi-page report');

  for (const table of ['existing', 'referred']) {
    for (const format of ['csv', 'xlsx', 'pdf']) {
      const l = await call('POST', '/api/staff/export-link', { token: S.owner, body: { table, format, filters: { data: 'demo', range: 'this_year' } } });
      const r = await call('GET', local(l.data.url).replace(base, ''));
      assert.equal(r.status, 200, `${table}.${format}`);
    }
  }
  const csv = await call('POST', '/api/staff/export-link', { token: S.owner, body: { table: 'referred', format: 'csv', filters: { data: 'demo', referrerId: S.referrer.id } } });
  const text = (await call('GET', local(csv.data.url).replace(base, ''))).text;
  assert.equal(text.trim().split('\r\n').length, 12, 'watermark + header + 10 referred students');
  assert.match(text, /\d{2}\/\d{2}\/\d{4}/, 'DD/MM/YYYY dates');
  // Lead Generation Report (Table 3): referrer list, one referrer, custom dates, Excel and CSV.
  const refs = await call('GET', '/api/staff/referrers?data=demo', { token: S.owner });
  assert.equal(refs.data.items.length, 30);
  assert.ok(refs.data.items.every((r) => r.leads === 10));
  const one = refs.data.items.find((r) => r.id === S.referrer.id);
  const lc = await call('POST', '/api/staff/export-link', { token: S.owner, body: { table: 'leads', format: 'csv', filters: { data: 'all', referrerId: one.id, range: 'custom', from: '2000-01-01', to: '2100-12-31' } } });
  const ltext = (await call('GET', local(lc.data.url).replace(base, ''))).text;
  assert.match(ltext, /LEAD GENERATION REPORT/);
  assert.match(ltext, new RegExp(`Referred by: ${one.name}`));
  assert.match(ltext, /SL NO,LEAD NAME,EMAIL ID,MOBILE NO,COURSE INTERESTED,REMARKS,OWNER REMARKS,STATUS/);
  assert.equal(ltext.split('\r\n').filter((l) => /^\d+,/.test(l)).length, 10, '10 leads for this referrer');
  // The owner sets each lead's status; it shows in the report and is audited.
  const firstLead = (await call('GET', `/api/staff/referred-students?data=all&referrerId=${one.id}&pageSize=1`, { token: S.owner })).data.items[0];
  assert.equal(firstLead.leadStatus, 'interested');
  const ls = await call('PATCH', `/api/staff/referred-students/${firstLead.id}`, { token: S.owner, body: { leadStatus: 'registered' } });
  assert.equal(ls.status, 200, ls.text);
  assert.equal(ls.data.leadStatusLabel, 'Registered');
  assert.equal((await call('PATCH', `/api/staff/referred-students/${firstLead.id}`, { token: S.owner, body: { leadStatus: 'maybe' } })).status, 400);
  assert.equal((await call('PATCH', `/api/staff/referred-students/${firstLead.id}`, { token: S.student.token, body: { leadStatus: 'not_registered' } })).status, 403);
  assert.equal((await call('GET', `/api/staff/referred-students?data=all&leadStatus=registered`, { token: S.owner })).data.total, 1);
  assert.equal((await sys("select count(*)::int as n from audit_log where action = 'lead_status_changed' and details->>'to' = 'registered'")).rows[0].n, 1);
  // Owner remarks are saved on the lead and exported.
  const or = await call('PATCH', `/api/staff/referred-students/${firstLead.id}`, { token: S.owner, body: { ownerRemarks: 'Called twice, joining in June' } });
  assert.equal(or.data.ownerRemarks, 'Called twice, joining in June');
  // Several referrers at once (Names checkboxes).
  const two = refs.data.items.slice(0, 2).map((r) => r.id).join(',');
  assert.equal((await call('GET', `/api/staff/referred-students?data=all&referrerId=${two}&pageSize=1`, { token: S.owner })).data.total, 20);
  const lc3 = await call('POST', '/api/staff/export-link', { token: S.owner, body: { table: 'leads', format: 'csv', filters: { data: 'all', referrerId: two } } });
  const t3 = (await call('GET', local(lc3.data.url).replace(base, ''))).text;
  assert.equal(t3.split('\r\n').filter((l) => /^\d+,/.test(l)).length, 20);
  assert.match(t3, new RegExp(`Referred by: [^\\r\\n]*${refs.data.items[1].name}`));
  const lc2 = await call('POST', '/api/staff/export-link', { token: S.owner, body: { table: 'leads', format: 'csv', filters: { data: 'all', referrerId: one.id } } });
  assert.match((await call('GET', local(lc2.data.url).replace(base, ''))).text, /"Called twice, joining in June",Registered/);
  const lx = await call('POST', '/api/staff/export-link', { token: S.owner, body: { table: 'leads', format: 'xlsx', filters: { data: 'all', range: 'custom', from: istDay(), to: istDay() } } });
  const xr = await call('GET', local(lx.data.url).replace(base, ''));
  assert.equal(xr.status, 200);
  assert.equal(xr.buf.subarray(0, 2).toString(), 'PK');
  const n = (await sys("select count(*)::int as n from audit_log where action = 'report_download' and details->>'role' = 'COLLEGE_OWNER'")).rows[0].n;
  assert.ok(n >= 5);
});

test('audit trail: logins, status changes, report actions, downloads, demo generation carry the role', async () => {
  const rows = (await sys('select action, details from audit_log')).rows;
  for (const a of ['admin_login', 'owner_login', 'owner_created', 'invitation_accepted', 'admission_status_changed', 'student_record_modified', 'report_created',
    'report_modified', 'report_submitted', 'report_approved', 'report_finalized', 'report_reopened', 'report_download', 'data_export', 'demo_data_generated']) {
    assert.ok(rows.some((r) => r.action === a), `audited: ${a}`);
  }
  const text = JSON.stringify(rows);
  assert.ok(!text.includes('Owner-Private-Pass-9') && !text.includes(ADMIN_PW), 'no passwords in the audit log');
});

test('owner: temporary password must be changed first; sessions do not outlive a day; MFA optional', async () => {
  await sys('update users set must_change_password = true where email = $1', [OWNER_EMAIL]);
  const { invalidateUser } = await import('../src/authz.js');
  invalidateUser((await sys('select id from users where email = $1', [OWNER_EMAIL])).rows[0].id);
  const blocked = await call('GET', '/api/staff/dashboard', { token: S.owner });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'password_change_required');
  const ch = await call('POST', '/api/me/password', { token: S.owner, body: { currentPassword: 'Owner-Private-Pass-9', newPassword: 'Owner-Second-Pass-10' } });
  assert.equal(ch.status, 200, ch.text);
  assert.equal((await call('GET', '/api/staff/dashboard', { token: ch.data.accessToken })).status, 200);
  assert.equal((await sys('select role from users where email = $1', [OWNER_EMAIL])).rows[0].role, 'owner', 'role kept');
  const s = (await sys("select max(s.expires_at - s.created_at) as d from auth_sessions s join users u on u.id = s.user_id where u.email = $1", [OWNER_EMAIL])).rows[0].d;
  assert.ok(s.days === undefined || s.days <= 1, 'owner sessions are short');
  const mfa = await call('GET', '/api/staff/mfa', { token: ch.data.accessToken });
  assert.deepEqual([mfa.data.enabled, mfa.data.required], [false, false]);
});

test('owner password reset inside the app, without email: one-time password, forced change, sessions ended', async () => {
  const ownerId = (await sys('select id from users where email = $1', [OWNER_EMAIL])).rows[0].id;
  const o = await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: 'Owner-Second-Pass-10' } });
  assert.equal((await call('POST', `/api/admin/users/${ownerId}/temp-password`, { token: o.data.accessToken })).status, 403, 'owner cannot reset itself this way');
  const jobs = (await sys('select count(*)::int as n from jobs')).rows[0].n;
  const r = await call('POST', `/api/admin/users/${ownerId}/temp-password`, { token: S.admin });
  assert.equal(r.status, 200, r.text);
  assert.match(r.data.temporaryPassword, /^Rahini-[A-Za-z0-9]{12}$/);
  assert.equal((await sys('select count(*)::int as n from jobs')).rows[0].n, jobs, 'no email queued');
  assert.equal((await call('GET', '/api/staff/permissions', { token: o.data.accessToken })).status, 401, 'old sessions ended');
  assert.equal((await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: 'Owner-Second-Pass-10' } })).status, 401, 'old password gone');
  const t = await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: r.data.temporaryPassword } });
  assert.equal(t.data.user.mustChangePassword, true);
  assert.equal((await call('GET', '/api/staff/dashboard', { token: t.data.accessToken })).status, 403, 'must choose a password first');
  const ch = await call('POST', '/api/me/password', { token: t.data.accessToken, body: { currentPassword: r.data.temporaryPassword, newPassword: 'Owner-Second-Pass-10' } });
  assert.equal(ch.status, 200, ch.text);
  assert.equal((await call('GET', '/api/staff/dashboard', { token: ch.data.accessToken })).status, 200);
  const a = (await sys("select details from audit_log where action = 'owner_temporary_password_set'")).rows;
  assert.equal(a.length, 1);
  assert.ok(!JSON.stringify(a).includes(r.data.temporaryPassword), 'password not logged');
});

test('pause switch stops the owner too; only the super administrator keeps access', async () => {
  const o = await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: 'Owner-Second-Pass-10' } });
  S.owner = o.data.accessToken;
  await call('PATCH', '/api/admin/settings', { token: S.admin, body: { service_paused: true } });
  assert.equal((await call('GET', '/api/staff/dashboard', { token: o.data.accessToken })).status, 503);
  assert.equal((await call('GET', '/api/staff/dashboard', { token: S.admin })).status, 200);
  await call('PATCH', '/api/admin/settings', { token: S.admin, body: { service_paused: false } });
  await sleep(50);
});

test('removing demo data deletes only demonstration records; real records untouched', async () => {
  assert.equal((await call('DELETE', '/api/admin/demo-data', { token: S.admin, body: {} })).status, 400, 'confirmation required');
  const r = await call('DELETE', '/api/admin/demo-data', { token: S.admin, body: { confirm: 'DELETE DEMO DATA' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.removedUsers, 330);
  assert.equal(r.data.removedReferrals, 300);
  assert.equal((await sys('select count(*)::int as n from users where is_demo')).rows[0].n, 0);
  const real = (await sys('select id, full_name, email, mobile_enc, referral_code, status, created_at from users where id = $1', [S.student.id])).rows[0];
  assert.deepEqual(real, S.realBefore);
  assert.ok((await sys("select 1 from users where email = $1 and role = 'owner'", [OWNER_EMAIL])).rows.length, 'owner kept');
  assert.ok((await sys("select 1 from audit_log where action = 'demo_data_removed'")).rows.length);
  // The finalized report keeps its snapshot even after the demo rows are gone.
  const v = (await call('GET', `/api/staff/reports/${S.report.id}/versions`, { token: S.owner })).data.items.find((x) => x.frozen);
  const snap = await call('GET', `/api/staff/reports/${S.report.id}/versions/${v.id}`, { token: S.admin });
  assert.equal(snap.data.data.detailed.length > 0, true);
});

test('website: served from the API origin with a strict policy; browser sessions use an HttpOnly cookie', async () => {
  const home = await call('GET', '/');
  assert.equal(home.status, 200);
  assert.match(home.text, /id="root"/);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  const js = await call('GET', '/_expo/static/js/web/app.js');
  assert.match(js.headers.get('cache-control'), /immutable/);
  assert.match(await (await fetch(`${base}/some/screen`, { headers: { accept: 'text/html' } })).text(), /id="root"/, 'deep links open the site');
  assert.equal((await call('GET', '/api/nope')).status, 404, 'API paths are not swallowed');

  const web = { 'x-rahini-client': 'web' };
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...web }, body: JSON.stringify({ email: 'real.student@example.com', password: 'Student123' }) });
  const body = await login.json();
  assert.equal(login.status, 200);
  assert.equal(body.refreshToken, undefined, 'refresh token never reaches page scripts');
  assert.ok(body.accessToken && body.cookieSession);
  const set = login.headers.get('set-cookie');
  assert.match(set, /rahini_rt=[A-Za-z0-9_-]+; Path=\/api\/auth; HttpOnly; SameSite=Strict/);
  const cookie = set.split(';')[0];
  const r = await fetch(`${base}/api/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, ...web }, body: '{}' });
  const rb = await r.json();
  assert.equal(r.status, 200, JSON.stringify(rb));
  assert.ok(rb.accessToken && rb.refreshToken === undefined);
  const next = r.headers.get('set-cookie').split(';')[0];
  assert.notEqual(next, cookie, 'rotated');
  const reuse = await fetch(`${base}/api/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, ...web }, body: '{}' });
  assert.ok([401, 409].includes(reuse.status), 'old cookie cannot be replayed');
  const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: next, ...web }, body: '{}' });
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: next, ...web }, body: '{}' })).status, 401, 'logged out');
  // Phones are unchanged: the token stays in the response body.
  const phone = await call('POST', '/api/auth/login', { body: { email: 'real.student@example.com', password: 'Student123' } });
  assert.ok(phone.data.refreshToken);
});

test('Refer a friend leads are in the report; owner edits course, status, remarks; students see only their own leads', async () => {
  // Two students; A refers a friend with the form.
  const reg = async (name, email, mobile) => (await call('POST', '/api/auth/register', { body: { fullName: name, email, mobile, courseId: 'dmlt', password: 'Student123' } })).data;
  const A = await reg('Nikhil Vankala', 'student.a@example.com', '9811111111');
  const B = await reg('Other Student', 'student.b@example.com', '9822222222');
  const sent = await call('POST', '/api/referrals', { token: A.accessToken, body: { friendName: 'Balaji Friend', friendMobile: '9833333333', friendEmail: 'balaji.friend@example.com', courseId: 'dmlt', note: 'Wants evening batch' } });
  assert.equal(sent.status, 201, sent.text);
  // And one friend registers with A's referral code.
  const coded = await call('POST', '/api/auth/register', { body: { fullName: 'Coded Friend', email: 'coded.friend@example.com', mobile: '9855555555', courseId: 'dmlt', password: 'Student123', referralCode: A.user.referralCode } });
  assert.equal(coded.status, 201, coded.text);

  const ownerTok = (await call('POST', '/api/auth/login', { body: { email: OWNER_EMAIL, password: 'Owner-Second-Pass-10' } })).data.accessToken;
  const refs = (await call('GET', '/api/staff/referrers?data=all', { token: ownerTok })).data.items;
  const a = refs.find((r) => r.name === 'Nikhil Vankala');
  assert.ok(a && a.leads === 2, 'form lead and code lead both counted');
  assert.equal(a.email, 'student.a@example.com', 'Names list carries the student email');
  const newest = (await call('GET', '/api/staff/leads?data=all&sort=referral&dir=desc&pageSize=1', { token: ownerTok })).data.items[0];
  assert.ok(['Coded Friend', 'Balaji Friend'].includes(newest.name), 'newest leads come first');
  const list = await call('GET', `/api/staff/leads?data=all&referrerId=${a.id}`, { token: ownerTok });
  assert.equal(list.data.total, 2);
  const lead = list.data.items.find((x) => x.kind === 'form');
  assert.deepEqual([lead.kind, lead.name, lead.email, lead.phone, lead.remarks], ['form', 'Balaji Friend', 'balaji.friend@example.com', '9833333333', 'Wants evening batch']);

  const up = await call('PATCH', `/api/staff/leads/form/${lead.id}`, { token: ownerTok, body: { courseId: 'otat', leadStatus: 'registered', ownerRemarks: 'Switched to OTAT' } });
  assert.equal(up.status, 200, up.text);
  assert.match(up.data.interestedCourse, /^OTAT/);
  assert.equal(up.data.leadStatusLabel, 'Registered');
  assert.equal(up.data.ownerRemarks, 'Switched to OTAT');
  assert.equal((await call('PATCH', `/api/staff/leads/form/${lead.id}`, { token: ownerTok, body: { courseId: 'nope' } })).status, 400);
  assert.ok((await sys("select 1 from audit_log where action = 'lead_course_changed'")).rows.length);
  // Course change on a registered (code) lead too.
  const regLead = list.data.items.find((x) => x.kind === 'reg');
  assert.equal((await call('PATCH', `/api/staff/leads/reg/${regLead.id}`, { token: ownerTok, body: { courseId: 'ddt' } })).data.interestedCourse.slice(0, 3), 'DDT');

  // Export includes the form lead.
  const l = await call('POST', '/api/staff/export-link', { token: ownerTok, body: { table: 'leads', format: 'csv', filters: { data: 'all', referrerId: a.id } } });
  assert.match((await call('GET', local(l.data.url).replace(base, ''))).text, /Balaji Friend,balaji\.friend@example\.com,'?9833333333,OTAT/);

  // Students: own leads only, read-only, no internal remarks.
  const mine = await call('GET', '/api/me/referral-report', { token: A.accessToken });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.total, 2);
  const bf = mine.data.items.find((x) => x.name === 'Balaji Friend');
  assert.equal(bf.status, 'Registered');
  assert.equal(bf.ownerRemarks, undefined, 'no owner remarks for students');
  assert.equal(JSON.stringify(mine.data).includes('Switched to OTAT'), false);
  assert.equal((await call('GET', '/api/me/referral-report', { token: B.accessToken })).data.total, 0, 'another student sees nothing');
  assert.equal((await call('PATCH', `/api/staff/leads/form/${lead.id}`, { token: A.accessToken, body: { leadStatus: 'not_interested' } })).status, 403, 'students cannot update');
  assert.equal((await call('GET', '/api/staff/leads', { token: A.accessToken })).status, 403);
});

test('referral codes switched off: none shown, codes ignored at sign-up, link page retired; friends still linked by mobile', async () => {
  const { config } = await import('../src/config.js');
  config.referralCodesEnabled = false;
  try {
    const owner = (await sys("select referral_code from users where email = 'student.a@example.com'")).rows[0].referral_code;
    const me = await call('POST', '/api/auth/login', { body: { email: 'student.a@example.com', password: 'Student123' } });
    assert.equal(me.data.user.referralCode, null);
    assert.equal(me.data.user.referralLink, null);
    assert.equal((await call('GET', `/api/referral-codes/${owner}`)).data.valid, false);
    assert.equal((await call('GET', `/r/${owner}`)).status, 410);
    const c = await call('POST', '/api/auth/register', { body: { fullName: 'Code User', email: 'code.user@example.com', mobile: '9844444444', courseId: 'dmlt', password: 'Student123', referralCode: owner } });
    assert.equal(c.status, 201, 'code ignored, not an error');
    assert.equal((await sys('select count(*)::int as n from referral_registrations rr join users u on u.id = rr.referee_id where u.email = $1', ['code.user@example.com'])).rows[0].n, 0);
    // The friend sent with "Refer a friend" registers with the same mobile: linked automatically.
    const f = await call('POST', '/api/auth/register', { body: { fullName: 'Balaji Friend', email: 'balaji.friend@example.com', mobile: '9833333333', courseId: 'dmlt', password: 'Student123' } });
    assert.equal(f.status, 201, f.text);
    const linked = (await sys(`select rr.source from referral_registrations rr join users u on u.id = rr.referee_id where u.email = 'balaji.friend@example.com'`)).rows[0];
    assert.equal(linked?.source, 'lead_match');
    const A = (await call('POST', '/api/auth/login', { body: { email: 'student.a@example.com', password: 'Student123' } })).data;
    const mine = await call('GET', '/api/me/referral-report', { token: A.accessToken });
    assert.equal(mine.data.total, 2, 'the registered friend is counted once (form lead replaced)');
  } finally { config.referralCodesEnabled = true; }
});
