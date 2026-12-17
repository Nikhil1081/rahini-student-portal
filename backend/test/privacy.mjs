// Administrator privacy test. Runs against a live API and its database.
//   API_URL=http://localhost:4000/api DATABASE_URL=... JWT_SECRET=... ADMIN_PASSWORD=... node test/privacy.mjs
// The server must run with DEMO_SHOW_RESET_CODE=true for the password-reset checks.
import pg from 'pg';
import jwt from 'jsonwebtoken';

const API = process.env.API_URL || 'http://localhost:4000/api';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'nikhilofficial1324@gmail.com').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const JWT_SECRET = process.env.JWT_SECRET;
if (!ADMIN_PASSWORD || !JWT_SECRET || !process.env.DATABASE_URL) {
  console.error('Set ADMIN_PASSWORD, JWT_SECRET and DATABASE_URL.');
  process.exit(2);
}

let failures = 0;
let passes = 0;
const studentResponses = []; // every body student A, the anonymous visitor or the impostor received

async function call(method, path, { token, body, raw } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text, headers: res.headers, raw };
}
const asStudent = async (...args) => {
  const r = await call(...args);
  studentResponses.push(r.text);
  return r;
};

function check(name, cond, detail = '') {
  if (cond) { passes++; console.log('PASS', name); } else { failures++; console.log('FAIL', name, detail); }
}

const tag = Date.now().toString(36);
const mobileOf = (n) => `98${String(Date.now()).slice(-6)}${n}${n}`.slice(0, 10);
const mk = (n, name) => ({ fullName: name, email: `${name.toLowerCase().replace(/\s/g, '.')}.${tag}@rahini.test`, mobile: mobileOf(n), courseId: 'dmlt', password: 'Student123' });

/* ---------- Accounts ---------- */
const adminLogin = await call('POST', '/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
check('administrator can log in', adminLogin.status === 200 && adminLogin.data.user?.isAdmin === true, JSON.stringify(adminLogin.data));
const adminToken = adminLogin.data.token;
const adminId = adminLogin.data.user?.id;

const A = mk(1, 'Student Alpha');
const B = mk(2, 'Student Beta');
const regA = await asStudent('POST', '/auth/register', { body: A });
const regB = await call('POST', '/auth/register', { body: B }); // B's own data: not counted against A
check('two ordinary students register', regA.status === 201 && regB.status === 201, `${regA.status} ${regB.status}`);
check('students are not administrators', regA.data.user?.isAdmin === false && regA.data.user?.role === 'student');
const tA = regA.data.token;
const tB = regB.data.token;

const F = mk(3, 'Friend Foxtrot'); // referred by A, will register later
const G = mk(4, 'Friend Golf'); // referred by B
const refA = await asStudent('POST', '/referrals', { token: tA, body: { friendName: F.fullName, friendMobile: F.mobile, friendEmail: F.email, courseId: 'otat', note: 'Private note from A' } });
const refB = await call('POST', '/referrals', { token: tB, body: { friendName: G.fullName, friendMobile: G.mobile, friendEmail: G.email, courseId: 'dmit', note: 'Private note from B' } });
check('students can submit referrals', refA.status === 201 && refB.status === 201);
check('referral response to student has no stored contact fields', refA.data.referral && !('friendMobile' in refA.data.referral) && !('friendEmail' in refA.data.referral));

const staffNotice = await call('POST', '/notices', { token: adminToken, body: { title: 'Admin only memo', body: `Internal ${tag}`, audience: 'staff' } });
check('administrator can publish a notice', staffNotice.status === 201);

/* ---------- Ordinary student: every admin route is closed ---------- */
const adminRoutes = [
  ['GET', '/admin/students'], ['GET', '/admin/referrals'], ['GET', '/admin/stats'],
  ['GET', '/admin/export/students.csv'], ['GET', '/admin/export/referrals.csv'],
  ['PATCH', `/admin/referrals/${refB.data.referral?.id}`, { status: 'closed' }],
  ['POST', '/notices', { title: 'Hack', body: 'Hack notice' }]
];
for (const [m, p, body] of adminRoutes) {
  const r = await asStudent(m, p, { token: tA, body });
  check(`student blocked: ${m} ${p}`, r.status === 403, `${r.status} ${r.text.slice(0, 120)}`);
}
for (const [m, p, body] of adminRoutes) {
  const r = await call(m, p, { body });
  check(`anonymous blocked: ${m} ${p}`, r.status === 401, `${r.status}`);
}
for (const p of ['/admin/../admin/students', '/admin/students?scope=all', '/ADMIN/students', '/admin//students', '/admin/students/']) {
  const r = await asStudent('GET', p, { token: tA });
  check(`student blocked on URL variant ${p}`, r.status === 403 || r.status === 404, `${r.status}`);
}

const myRefs = await asStudent('GET', '/referrals', { token: tA });
check('student sees only own referrals', myRefs.status === 200 && myRefs.data.length === 1 && myRefs.data[0].friendName === F.fullName, JSON.stringify(myRefs.data));
const scopeAll = await asStudent('GET', '/referrals?scope=all', { token: tA });
check('?scope=all gives a student nothing extra', scopeAll.status === 200 && scopeAll.data.length === 1);
const allowedKeys = new Set(['id', 'friendName', 'courseCode', 'status', 'registered', 'createdAt']);
check('student referral list carries no contact details', myRefs.data.every((r) => Object.keys(r).every((k) => allowedKeys.has(k))), JSON.stringify(myRefs.data));
const meA = await asStudent('GET', '/me', { token: tA });
check('/me returns only the caller', meA.status === 200 && meA.data.user.email === A.email && meA.data.user.isAdmin === false);
const payA = await asStudent('GET', '/payments', { token: tA });
check('student payments list is own only', payA.status === 200 && Array.isArray(payA.data) && payA.data.length === 0);
const noticesA = await asStudent('GET', '/notices', { token: tA });
check('student does not receive admin-only notices', noticesA.status === 200 && !noticesA.data.some((n) => n.audience === 'staff'));
check('student responses are not cacheable', (myRefs.headers.get('cache-control') || '').includes('no-store'));

/* ---------- Forged or tampered tokens ---------- */
const forgedRole = jwt.sign({ sub: regA.data.user.id, tv: 0, role: 'admin', isAdmin: true }, JWT_SECRET, { expiresIn: '1h' });
const r1 = await asStudent('GET', '/admin/students', { token: forgedRole });
check('admin claims inside a student token are ignored', r1.status === 403, `${r1.status}`);
const wrongKey = jwt.sign({ sub: adminId, tv: 0 }, 'guessed-secret', { expiresIn: '1h' });
const r2 = await asStudent('GET', '/admin/students', { token: wrongKey });
check('token signed with a wrong key is rejected', r2.status === 401, `${r2.status}`);
const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
const payload = Buffer.from(JSON.stringify({ sub: adminId, tv: 0 })).toString('base64url');
const r3 = await asStudent('GET', '/admin/students', { token: `${header}.${payload}.` });
check('unsigned (alg none) token is rejected', r3.status === 401, `${r3.status}`);

/* ---------- Administrator account cannot be claimed or reset ---------- */
const takeover = await asStudent('POST', '/auth/register', { body: { ...mk(5, 'Impostor'), email: ADMIN_EMAIL.toUpperCase() } });
check('nobody can register the administrator email', takeover.status === 409, `${takeover.status}`);
const forgotAdmin = await asStudent('POST', '/auth/forgot', { body: { email: ADMIN_EMAIL } });
check('no reset code is issued for the administrator', forgotAdmin.status === 200 && !forgotAdmin.data.demoCode);
const resetAdmin = await asStudent('POST', '/auth/reset', { body: { email: ADMIN_EMAIL, code: '123456', password: 'NewPass123' } });
check('administrator password cannot be reset from the app', resetAdmin.status === 400);
const adminStill = await call('POST', '/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
check('administrator password is unchanged', adminStill.status === 200);

/* ---------- Database role escalation does not grant access ---------- */
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const { rows: roleRows } = await db.query("select rolsuper, rolbypassrls, exists(select 1 from pg_roles where rolname = 'rahini_rls') as has_rls_role from pg_roles where rolname = current_user");
const needsSwitch = roleRows[0].rolsuper || roleRows[0].rolbypassrls;
async function inCtx(ctx, uid, fn) {
  await db.query('begin');
  try {
    if (needsSwitch) await db.query('set local role rahini_rls');
    await db.query("select set_config('app.ctx', $1, true), set_config('app.user_id', $2, true)", [ctx, uid || '']);
    return await fn();
  } finally {
    await db.query('rollback');
  }
}
async function system(sql, params) {
  await db.query('begin');
  await db.query("select set_config('app.ctx', 'system', true)");
  const r = await db.query(sql, params);
  await db.query('commit');
  return r;
}
await system("update users set role = 'admin' where id = $1", [regB.data.user.id]);
const escalated = await call('GET', '/admin/students', { token: tB });
studentResponses.push(escalated.text);
check('an admin role on any other email still gets no access', escalated.status === 403, `${escalated.status}`);
await system("update users set role = 'student' where id = $1", [regB.data.user.id]);

/* ---------- Referral registration updates both tables ---------- */
const regF = await asStudent('POST', '/auth/register', { body: F });
check('referred friend registers', regF.status === 201);
const H = mk(6, 'Friend Hotel');
const regH = await asStudent('POST', '/auth/register', { body: { ...H, referralCode: regA.data.user.studentId } });
check('friend registers with a referral code', regH.status === 201);
const myRefsAfter = await asStudent('GET', '/referrals', { token: tA });
check('student sees their referral marked registered', myRefsAfter.data.some((r) => r.friendName === F.fullName && r.registered && r.status === 'registered'), JSON.stringify(myRefsAfter.data));
check('referral-code sign-up appears in the referrer list', myRefsAfter.data.some((r) => r.friendName === H.fullName && r.registered));

/* ---------- Administrator sees everything ---------- */
const students = await call('GET', '/admin/students', { token: adminToken });
const sA = students.data.find?.((s) => s.email === A.email);
const sF = students.data.find?.((s) => s.email === F.email);
const sH = students.data.find?.((s) => s.email === H.email);
check('admin student table lists students with contact details', students.status === 200 && sA && sA.mobile === A.mobile && students.data.some((s) => s.email === B.email));
check('students table: referred friend linked to referrer', sF && sF.referredByStudentId === regA.data.user.studentId, JSON.stringify(sF));
check('students table: referral-code friend linked to referrer', sH && sH.referredByStudentId === regA.data.user.studentId);
check('students table: referrer counts updated', sA && sA.referralsMade === 2 && sA.referralsRegistered === 2, JSON.stringify(sA));
check('administrator is not listed as a student', !students.data.some((s) => s.email === ADMIN_EMAIL));
const refs = await call('GET', '/admin/referrals', { token: adminToken });
const rF = refs.data.find?.((r) => r.friendMobile === F.mobile);
check('admin referral table has full records', refs.status === 200 && rF && rF.friendEmail === F.email && rF.note === 'Private note from A' && rF.referrerMobile === A.mobile);
check('referrals table: registration linked', rF && rF.status === 'registered' && rF.registeredStudentId === regF.data.user.studentId, JSON.stringify(rF));
check('admin sees other students referrals too', refs.data.some((r) => r.friendMobile === G.mobile));
const upd = await call('PATCH', `/admin/referrals/${refB.data.referral.id}`, { token: adminToken, body: { status: 'contacted' } });
check('admin can update a referral status', upd.status === 200);
const stats = await call('GET', '/admin/stats', { token: adminToken });
check('admin analytics', stats.status === 200 && stats.data.students >= 5 && stats.data.referralsRegistered >= 2, JSON.stringify(stats.data));
const csvS = await call('GET', '/admin/export/students.csv', { token: adminToken });
const csvR = await call('GET', '/admin/export/referrals.csv', { token: adminToken });
check('admin exports students CSV', csvS.status === 200 && (csvS.headers.get('content-type') || '').startsWith('text/csv') && csvS.text.includes(A.email));
check('admin exports referrals CSV', csvR.status === 200 && csvR.text.includes(F.mobile) && csvR.text.includes(G.mobile));
check('admin responses are not cacheable', (students.headers.get('cache-control') || '').includes('no-store'));

/* ---------- Password reset signs the account out ---------- */
const forgotB = await call('POST', '/auth/forgot', { body: { email: B.email } });
if (forgotB.data.demoCode) {
  const resetB = await call('POST', '/auth/reset', { body: { email: B.email, code: forgotB.data.demoCode, password: 'Changed123' } });
  const oldTokenB = await call('GET', '/me', { token: tB });
  check('password reset invalidates old sessions', resetB.status === 200 && oldTokenB.status === 401, `${resetB.status} ${oldTokenB.status}`);
} else {
  console.log('SKIP password reset check (DEMO_SHOW_RESET_CODE is off)');
}

/* ---------- No admin-only data ever reached a student ---------- */
const leaked = studentResponses.join('\n');
const secrets = [B.email, B.mobile, G.mobile, G.email, 'Private note from B', `Internal ${tag}`, ADMIN_EMAIL];
const found = secrets.filter((s) => leaked.toLowerCase().includes(s.toLowerCase()));
check('no other student or admin data appears in any student response', found.length === 0, `found: ${found.join(', ')}`);

/* ---------- Database-level enforcement (row-level security) ---------- */
const aId = regA.data.user.id;
const bId = regB.data.user.id;
await inCtx('student', aId, async () => {
  const u = await db.query('select id from users');
  check('DB: student context sees only its own user row', u.rows.length === 1 && u.rows[0].id === aId, `${u.rows.length} rows`);
  const r = await db.query('select referrer_id from referrals');
  check('DB: student context sees only its own referrals', r.rows.length > 0 && r.rows.every((x) => x.referrer_id === aId));
  const p = await db.query('select 1 from payments');
  check('DB: student context sees no other payments', p.rows.length === 0);
  const u2 = await db.query("update referrals set status = 'closed' where referrer_id = $1", [bId]);
  check('DB: student context cannot change other referrals', u2.rowCount === 0);
  const u3 = await db.query("update users set role = 'admin' where id = $1", [bId]);
  check('DB: student context cannot change other users', u3.rowCount === 0);
});
await inCtx('student', aId, async () => {
  let blocked = false;
  try {
    await db.query("insert into referrals (referrer_id, friend_name, friend_mobile, course_id) values ($1, 'x', '9000000000', 'dmlt')", [bId]);
  } catch (e) { blocked = /row-level security/i.test(e.message); }
  check('DB: student context cannot write rows for someone else', blocked);
});
await inCtx('public', null, async () => {
  const u = await db.query('select 1 from users');
  const r = await db.query('select 1 from referrals');
  check('DB: queries without a user context return nothing', u.rows.length === 0 && r.rows.length === 0);
});
await inCtx('admin', adminId, async () => {
  const u = await db.query("select count(*)::int as n from users where role = 'student'");
  check('DB: admin context sees all students', u.rows[0].n >= 5);
});
await db.end();

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
