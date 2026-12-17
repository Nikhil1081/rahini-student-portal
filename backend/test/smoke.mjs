// End-to-end smoke test. Run against a live API:
//   API_URL=http://localhost:4000/api node test/smoke.mjs
const API = process.env.API_URL || 'http://localhost:4000/api';
let failures = 0;

async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data };
}

function check(name, cond, detail = '') {
  if (cond) console.log('PASS', name);
  else { failures++; console.log('FAIL', name, detail); }
}

const suffix = Date.now().toString(36);
const newEmail = `test.${suffix}@rahini.test`;
const newPassword = 'Test1234';

// 1. Health and courses
const health = await call('GET', '/health');
check('health endpoint is up', health.status === 200 && health.data.ok);
const courses = await call('GET', '/courses');
check('lists four diploma courses', courses.status === 200 && courses.data.length === 4);

// 2. Protected routes reject anonymous calls
const anon = await call('GET', '/me');
check('/me rejects anonymous request', anon.status === 401);

// 3. Demo student login
const demoLogin = await call('POST', '/auth/login', { body: { email: 'student.demo@rahini.test', password: 'Demo@1234' } });
check('demo student can log in', demoLogin.status === 200 && demoLogin.data.token, JSON.stringify(demoLogin.data));
const studentToken = demoLogin.data.token;
check('demo student has a student ID', demoLogin.data.user?.studentId === 'RPMC-DEMO-0001');

const wrongPw = await call('POST', '/auth/login', { body: { email: 'student.demo@rahini.test', password: 'wrong-password' } });
check('wrong password is rejected', wrongPw.status === 401);

// 4. Registration creates a student with a generated ID
const reg = await call('POST', '/auth/register', {
  body: { fullName: 'Test Student', email: newEmail, mobile: '9876543210', courseId: 'otat', password: newPassword }
});
check('registration succeeds', reg.status === 201 && reg.data.token, JSON.stringify(reg.data));
check('new student gets RPMC ID', /^RPMC-\d{4}-\d{4}$/.test(reg.data.user?.studentId || ''));
const dup = await call('POST', '/auth/register', {
  body: { fullName: 'Test Student', email: newEmail, mobile: '9876543210', courseId: 'otat', password: newPassword }
});
check('duplicate email is rejected', dup.status === 409);
const weak = await call('POST', '/auth/register', {
  body: { fullName: 'Weak Pass', email: `weak.${suffix}@rahini.test`, mobile: '9876543210', courseId: 'otat', password: 'short' }
});
check('weak password is rejected', weak.status === 400);

// 5. Profile
const me = await call('GET', '/me', { token: reg.data.token });
check('/me returns the new account', me.status === 200 && me.data.user.email === newEmail);
const patch = await call('PATCH', '/me', { token: reg.data.token, body: { fullName: 'Test Student Updated', mobile: '9876543211' } });
check('profile update works', patch.status === 200 && patch.data.user.fullName === 'Test Student Updated');

// 6. Referral: student creates a lead, gets a WhatsApp link
const ref = await call('POST', '/referrals', {
  token: studentToken,
  body: { friendName: 'Friend One', friendMobile: '9123456789', courseId: 'dmlt', note: 'Interested in lab work' }
});
check('student can refer a friend', ref.status === 201 && ref.data.referral?.id, JSON.stringify(ref.data));
check('referral returns a WhatsApp link', String(ref.data.whatsappUrl || '').startsWith('https://wa.me/'));
const bogusRef = await call('POST', '/referrals', { token: studentToken, body: { friendName: 'X', friendMobile: '1', courseId: 'dmlt' } });
check('invalid referral is rejected', bogusRef.status === 400);

const myRefs = await call('GET', '/referrals', { token: studentToken });
check('student sees own referrals', myRefs.status === 200 && myRefs.data.some((r) => r.id === ref.data.referral.id));

// 7. Staff permissions
// 7. Administrator permissions (needs ADMIN_PASSWORD; the full matrix is in test/privacy.mjs)
const adminEmail = process.env.ADMIN_EMAIL || 'nikhilofficial1324@gmail.com';
const retired = await call('POST', '/auth/login', { body: { email: 'admissions.demo@rahini.test', password: 'Demo@1234' } });
check('old demo staff account no longer exists', retired.status === 401);
const studentStats = await call('GET', '/admin/stats', { token: studentToken });
check('students cannot open admin stats', studentStats.status === 403);
const studentPatch = await call('PATCH', `/admin/referrals/${ref.data.referral.id}`, { token: studentToken, body: { status: 'enrolled' } });
check('students cannot change referral status', studentPatch.status === 403);
if (process.env.ADMIN_PASSWORD) {
  const adminLogin = await call('POST', '/auth/login', { body: { email: adminEmail, password: process.env.ADMIN_PASSWORD } });
  const adminToken = adminLogin.data.token;
  check('administrator can log in', adminLogin.status === 200 && adminLogin.data.user.isAdmin);
  const allRefs = await call('GET', '/admin/referrals', { token: adminToken });
  check('admin sees all referrals', allRefs.status === 200 && allRefs.data.some((r) => r.id === ref.data.referral.id));
  const updated = await call('PATCH', `/admin/referrals/${ref.data.referral.id}`, { token: adminToken, body: { status: 'contacted' } });
  check('admin can update referral status', updated.status === 200 && updated.data.status === 'contacted');
  const notice = await call('POST', '/notices', { token: adminToken, body: { title: 'Orientation', body: 'Orientation is on Monday at 10am.', audience: 'students' } });
  check('admin can publish a notice', notice.status === 201);
  const studentNotices = await call('GET', '/notices', { token: studentToken });
  check('students see the notice', studentNotices.status === 200 && studentNotices.data.some((n) => n.title === 'Orientation'));
  const stats = await call('GET', '/admin/stats', { token: adminToken });
  check('admin stats load', stats.status === 200 && typeof stats.data.students === 'number');
}

// 8. Password reset (demo returns the code)
const forgot = await call('POST', '/auth/forgot', { body: { email: newEmail } });
check('forgot password returns a code in demo mode', forgot.status === 200 && /^\d{6}$/.test(forgot.data.demoCode || ''));
const badReset = await call('POST', '/auth/reset', { body: { email: newEmail, code: '000000', password: 'Newpass123' } });
check('wrong reset code is rejected', badReset.status === 400);
const reset = await call('POST', '/auth/reset', { body: { email: newEmail, code: forgot.data.demoCode, password: 'Newpass123' } });
check('reset with correct code succeeds', reset.status === 200);
const relogin = await call('POST', '/auth/login', { body: { email: newEmail, password: 'Newpass123' } });
check('can log in with the new password', relogin.status === 200 && relogin.data.token);
const reuse = await call('POST', '/auth/reset', { body: { email: newEmail, code: forgot.data.demoCode, password: 'Another123' } });
check('reset code cannot be reused', reuse.status === 400);

// 9. Payments: without Razorpay keys the API says so clearly
const order = await call('POST', '/payments/order', { token: studentToken });
check('payments report not configured without keys', order.status === 503);

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
