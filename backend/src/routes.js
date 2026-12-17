import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { query, withContext } from './db.js';
import { ADMIN_EMAIL, isAdminRow } from './admin.js';

export const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\+?\d{10,13}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESET_TTL_MS = 15 * 60 * 1000;
const GENERIC_RESET_MSG = 'If an account exists for this email, a 6-digit reset code has been created. It is valid for 15 minutes.';
const REFERRAL_STATUSES = ['new', 'contacted', 'registered', 'enrolled', 'closed'];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, error) => res.status(400).json({ error });
const sha = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const normEmail = (v) => String(v || '').trim().toLowerCase();
const normMobile = (v) => String(v || '').replace(/[\s-]/g, '');

// Runs the handler's queries with the caller's row-level security context.
const asCaller = (req, fn) => withContext(req.user.ctx, req.user.sub, fn);

function validPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    return 'Use at least 8 characters, with a letter and a number.';
  }
  return null;
}

function signToken(user) {
  // The token carries no role. Access is decided from the database on every request.
  return jwt.sign({ sub: user.id, tv: user.token_version || 0 }, process.env.JWT_SECRET, {
    expiresIn: isAdminRow(user) ? '12h' : '30d'
  });
}

function publicUser(u) {
  return {
    id: u.id,
    studentId: u.student_id,
    role: isAdminRow(u) ? 'admin' : 'student',
    isAdmin: isAdminRow(u),
    fullName: u.full_name,
    email: u.email,
    mobile: u.mobile,
    courseId: u.course_id,
    createdAt: u.created_at
  };
}

/* ---------- Auth middleware ---------- */
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in.' });
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Your session has expired. Please log in again.' });
  }
  if (!UUID_RE.test(String(payload.sub || ''))) return res.status(401).json({ error: 'Please log in again.' });

  withContext('system', null, (q) => q('select id, role, email, token_version from users where id = $1', [payload.sub]))
    .then(({ rows }) => {
      const u = rows[0];
      if (!u || u.token_version !== payload.tv) {
        return res.status(401).json({ error: 'Your session has expired. Please log in again.' });
      }
      const isAdmin = isAdminRow(u);
      req.user = { sub: u.id, isAdmin, ctx: isAdmin ? 'admin' : 'student' };
      next();
    })
    .catch(next);
}

function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) {
    console.warn('Blocked non-admin request to %s %s from user %s', req.method, req.originalUrl, req.user?.sub);
    return res.status(403).json({ error: 'Administrator access only.' });
  }
  next();
}

/* ---------- Outbound WhatsApp alert (WhatsApp Business Cloud API) ---------- */
async function sendWhatsAppAlert(text) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return false;
  const to = process.env.ADMIN_WHATSAPP || '919945344559';
  const res = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } })
  });
  if (!res.ok) console.error('WhatsApp alert failed', res.status, await res.text());
  return res.ok;
}

/* ---------- Health and public data ---------- */
router.get('/health', (req, res) => res.json({ ok: true }));

router.get('/courses', wrap(async (req, res) => {
  const { rows } = await query('select id, code, name, fee_inr from courses where active order by code');
  res.json(rows.map((c) => ({ id: c.id, code: c.code, name: c.name, feeInr: c.fee_inr })));
}));

/* ---------- Auth ---------- */
router.post('/auth/register', wrap(async (req, res) => {
  const fullName = String(req.body?.fullName || '').trim();
  const email = normEmail(req.body?.email);
  const mobile = normMobile(req.body?.mobile);
  const courseId = String(req.body?.courseId || '');
  const password = req.body?.password;
  const referralCode = String(req.body?.referralCode || '').trim().toUpperCase().slice(0, 40);

  if (fullName.length < 2) return bad(res, 'Enter your full name.');
  if (!EMAIL_RE.test(email)) return bad(res, 'Enter a valid email address.');
  if (email === ADMIN_EMAIL) return res.status(409).json({ error: 'This email address cannot be used to register.' });
  if (!MOBILE_RE.test(mobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  const pwProblem = validPassword(password);
  if (pwProblem) return bad(res, pwProblem);

  const course = await query('select id, code from courses where id = $1 and active', [courseId]);
  if (!course.rows.length) return bad(res, 'Choose a diploma course.');
  const hash = await bcrypt.hash(password, 12);

  const result = await withContext('auth', null, async (q) => {
    const exists = await q('select 1 from users where email = $1', [email]);
    if (exists.rows.length) return { conflict: true };

    const { rows } = await q(
      `insert into users (student_id, full_name, email, mobile, course_id, password_hash)
       values ('RPMC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('student_number_seq')::text, 4, '0'), $1, $2, $3, $4, $5)
       returning *`,
      [fullName, email, mobile, courseId, hash]
    );
    const user = rows[0];

    // Referral linking. Both tables update in the same transaction:
    // the referral is marked registered, and the new student records who referred them.
    await q.setContext('system', null);
    let referrer = null;
    const match = await q(
      `select r.id, r.referrer_id from referrals r
       where r.registered_user_id is null and r.status <> 'closed'
         and (r.friend_mobile = $1 or lower(r.friend_email) = $2)
       order by r.created_at desc limit 1`,
      [mobile, email]
    );
    if (match.rows.length) {
      referrer = match.rows[0].referrer_id;
      await q(
        `update referrals set registered_user_id = $1, registered_at = now(), updated_at = now(),
           status = case when status in ('new', 'contacted') then 'registered' else status end
         where id = $2`,
        [user.id, match.rows[0].id]
      );
    } else if (referralCode) {
      const r = await q("select id from users where student_id = $1 and role = 'student' and id <> $2", [referralCode, user.id]);
      if (r.rows.length) {
        referrer = r.rows[0].id;
        await q(
          `insert into referrals (referrer_id, friend_name, friend_mobile, friend_email, course_id, note,
             status, registered_user_id, registered_at)
           values ($1, $2, $3, $4, $5, 'Registered with a referral code', 'registered', $6, now())`,
          [referrer, fullName, mobile, email, courseId, user.id]
        );
      }
    }
    if (referrer) await q('update users set referred_by = $1 where id = $2', [referrer, user.id]);
    return { user, referred: Boolean(referrer) };
  });

  if (result.conflict) {
    return res.status(409).json({ error: 'An account with this email already exists. Log in or reset your password.' });
  }
  if (result.referred) {
    sendWhatsAppAlert(`Referred friend registered on Rahini Student Portal\nName: ${fullName}\nStudent ID: ${result.user.student_id}\nCourse: ${course.rows[0].code}`)
      .catch((err) => console.error('WhatsApp alert error', err));
  }
  res.status(201).json({ token: signToken(result.user), user: publicUser(result.user) });
}));

router.post('/auth/login', wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  const password = String(req.body?.password || '');
  const { rows } = await withContext('auth', null, (q) => q('select * from users where email = $1', [email]));
  const user = rows[0];
  const ok = user && (await bcrypt.compare(password, user.password_hash));
  if (!ok) return res.status(401).json({ error: 'Email or password is incorrect.' });
  res.json({ token: signToken(user), user: publicUser(user) });
}));

router.post('/auth/forgot', wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  // The administrator's password can only be changed on the server (ADMIN_PASSWORD).
  if (email === ADMIN_EMAIL) return res.json({ message: GENERIC_RESET_MSG });
  const code = String(crypto.randomInt(100000, 1000000));
  const found = await withContext('auth', null, async (q) => {
    const { rows } = await q('select id from users where email = $1', [email]);
    if (!rows.length) return false;
    await q(
      'update users set reset_code_hash = $1, reset_expires_at = $2 where id = $3',
      [sha(code), new Date(Date.now() + RESET_TTL_MS), rows[0].id]
    );
    return true;
  });
  // Production: send `code` by email or SMS here. Demo mode returns it so it can be tested.
  if (found && process.env.DEMO_SHOW_RESET_CODE === 'true') return res.json({ message: GENERIC_RESET_MSG, demoCode: code });
  res.json({ message: GENERIC_RESET_MSG });
}));

router.post('/auth/reset', wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  const code = String(req.body?.code || '').trim();
  const password = req.body?.password;
  if (email === ADMIN_EMAIL) return bad(res, 'The code is incorrect or has expired.');
  const pwProblem = validPassword(password);
  const outcome = await withContext('auth', null, async (q) => {
    const { rows } = await q('select * from users where email = $1', [email]);
    const user = rows[0];
    if (!user || !user.reset_code_hash || user.reset_code_hash !== sha(code)) return 'The code is incorrect or has expired.';
    if (new Date(user.reset_expires_at).getTime() < Date.now()) return 'That code has expired. Request a new one.';
    if (pwProblem) return pwProblem;
    const hash = await bcrypt.hash(password, 12);
    // Changing the password signs the account out on every device.
    await q(
      `update users set password_hash = $1, reset_code_hash = null, reset_expires_at = null,
         token_version = token_version + 1 where id = $2`,
      [hash, user.id]
    );
    return null;
  });
  if (outcome) return bad(res, outcome);
  res.json({ message: 'Password updated. Log in with your new password.' });
}));

/* ---------- Profile (own account only) ---------- */
router.get('/me', requireAuth, wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q('select * from users where id = $1', [req.user.sub]));
  if (!rows.length) return res.status(404).json({ error: 'Account not found.' });
  res.json({ user: publicUser(rows[0]) });
}));

router.patch('/me', requireAuth, wrap(async (req, res) => {
  const fullName = String(req.body?.fullName || '').trim();
  const mobile = normMobile(req.body?.mobile);
  if (fullName.length < 2) return bad(res, 'Enter your full name.');
  if (!MOBILE_RE.test(mobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  const { rows } = await asCaller(req, (q) => q(
    'update users set full_name = $1, mobile = $2 where id = $3 returning *',
    [fullName, mobile, req.user.sub]
  ));
  res.json({ user: publicUser(rows[0]) });
}));

/* ---------- Notices ---------- */
router.get('/notices', requireAuth, wrap(async (req, res) => {
  const audiences = req.user.isAdmin ? ['all', 'students', 'staff'] : ['all', 'students'];
  const { rows } = await query(
    'select id, title, body, audience, published_at from notices where audience = any($1) order by published_at desc limit 50',
    [audiences]
  );
  res.json(rows.map((n) => ({ id: n.id, title: n.title, body: n.body, audience: n.audience, publishedAt: n.published_at })));
}));

router.post('/notices', requireAuth, requireAdmin, wrap(async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const body = String(req.body?.body || '').trim();
  const audience = ['all', 'students', 'staff'].includes(req.body?.audience) ? req.body.audience : 'all';
  if (title.length < 3 || body.length < 3) return bad(res, 'Add a title and a message.');
  const { rows } = await asCaller(req, (q) => q(
    'insert into notices (title, body, audience, created_by) values ($1, $2, $3, $4) returning *',
    [title, body, audience, req.user.sub]
  ));
  res.status(201).json({ notice: { id: rows[0].id, title, body, audience, publishedAt: rows[0].published_at } });
}));

/* ---------- Referrals (students: own referrals, no contact details) ---------- */
const studentReferral = (r) => ({
  id: r.id,
  friendName: r.friend_name,
  courseCode: r.course_code,
  status: r.status,
  registered: Boolean(r.registered_user_id),
  createdAt: r.created_at
});

router.post('/referrals', requireAuth, wrap(async (req, res) => {
  if (req.user.isAdmin) return res.status(403).json({ error: 'Referrals are made from student accounts.' });
  const friendName = String(req.body?.friendName || '').trim();
  const friendMobile = normMobile(req.body?.friendMobile);
  const friendEmail = normEmail(req.body?.friendEmail);
  const courseId = String(req.body?.courseId || '');
  const note = String(req.body?.note || '').trim().slice(0, 500);

  if (friendName.length < 2) return bad(res, "Enter your friend's full name.");
  if (!MOBILE_RE.test(friendMobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  if (friendEmail && !EMAIL_RE.test(friendEmail)) return bad(res, 'Enter a valid email address or leave it blank.');

  const course = await query('select id, code from courses where id = $1 and active', [courseId]);
  if (!course.rows.length) return bad(res, 'Choose a course.');

  const { referral, ref } = await asCaller(req, async (q) => {
    const { rows } = await q(
      `insert into referrals (referrer_id, friend_name, friend_mobile, friend_email, course_id, note)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [req.user.sub, friendName, friendMobile, friendEmail || null, courseId, note || null]
    );
    const who = await q('select full_name, student_id, mobile from users where id = $1', [req.user.sub]);
    return { referral: rows[0], ref: who.rows[0] };
  });

  const alertText = [
    'New referral from Rahini Student Portal',
    `Referral ID: ${referral.id}`,
    `Referred by: ${ref.full_name} (${ref.student_id})`,
    `Referrer mobile: ${ref.mobile}`,
    `Friend: ${friendName}`,
    `Mobile: ${friendMobile}`,
    friendEmail ? `Email: ${friendEmail}` : null,
    `Course: ${course.rows[0].code}`,
    note ? `Note: ${note}` : null
  ].filter(Boolean).join('\n');

  // Automatic alert, when the WhatsApp Business API is configured. Never blocks the request.
  sendWhatsAppAlert(alertText).catch((err) => console.error('WhatsApp alert error', err));

  res.status(201).json({
    referral: studentReferral({ ...referral, course_code: course.rows[0].code }),
    // Tap-to-send fallback: opens the student's WhatsApp with the details they just typed.
    whatsappUrl: `https://wa.me/${process.env.ADMIN_WHATSAPP || '919945344559'}?text=${encodeURIComponent(alertText)}`
  });
}));

router.get('/referrals', requireAuth, wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q(
    `select r.id, r.friend_name, r.status, r.registered_user_id, r.created_at, c.code as course_code
     from referrals r join courses c on c.id = r.course_id
     where r.referrer_id = $1
     order by r.created_at desc limit 200`,
    [req.user.sub]
  ));
  res.json(rows.map(studentReferral));
}));

/* ---------- Fee payments (Razorpay) ---------- */
function razorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

router.get('/payments', requireAuth, wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q(
    `select p.*, c.code as course_code from payments p join courses c on c.id = p.course_id
     where p.student_id = $1 order by p.created_at desc limit 200`,
    [req.user.sub]
  ));
  res.json(rows.map((p) => ({ id: p.id, courseCode: p.course_code, amountInr: p.amount_inr, status: p.status, createdAt: p.created_at })));
}));

router.post('/payments/order', requireAuth, wrap(async (req, res) => {
  if (!razorpayConfigured()) return res.status(503).json({ error: 'Online fee payment is not set up yet. Please pay at the admissions office.' });

  const { rows } = await asCaller(req, (q) => q(
    'select u.course_id, c.fee_inr from users u join courses c on c.id = u.course_id where u.id = $1',
    [req.user.sub]
  ));
  const feeInr = rows[0]?.fee_inr || 0;
  if (!feeInr) return bad(res, 'Your course fee is not set yet. Contact the admissions office.');

  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const orderRes = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: feeInr * 100, currency: 'INR', receipt: `fee_${req.user.sub.slice(0, 8)}_${Date.now()}` })
  });
  if (!orderRes.ok) {
    console.error('Razorpay order failed', orderRes.status, await orderRes.text());
    return res.status(502).json({ error: 'Could not start the payment. Please try again.' });
  }
  const order = await orderRes.json();
  await asCaller(req, (q) => q(
    'insert into payments (student_id, course_id, amount_inr, gateway_order_id) values ($1, $2, $3, $4)',
    [req.user.sub, rows[0].course_id, feeInr, order.id]
  ));
  res.status(201).json({ orderId: order.id, amountPaise: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID });
}));

router.post('/payments/verify', requireAuth, wrap(async (req, res) => {
  if (!razorpayConfigured()) return res.status(503).json({ error: 'Online fee payment is not set up yet.' });
  const orderId = String(req.body?.orderId || '');
  const paymentId = String(req.body?.paymentId || '');
  const signature = String(req.body?.signature || '');
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
  const valid = signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!valid) return bad(res, 'Payment could not be verified.');
  const { rows } = await asCaller(req, (q) => q(
    `update payments set status = 'paid', gateway_payment_id = $1
     where gateway_order_id = $2 and student_id = $3 returning id, amount_inr`,
    [paymentId, orderId, req.user.sub]
  ));
  if (!rows.length) return res.status(404).json({ error: 'Payment not found.' });
  res.json({ status: 'paid', amountInr: rows[0].amount_inr });
}));

/* ---------- Administrator only ---------- */
const admin = Router();
admin.use(requireAuth, requireAdmin);
router.use('/admin', admin);

const STUDENTS_SQL = `
  select u.id, u.student_id, u.full_name, u.email, u.mobile, c.code as course_code, u.created_at,
         rb.student_id as referred_by_student_id, rb.full_name as referred_by_name,
         (select count(*) from referrals r where r.referrer_id = u.id)::int as referrals_made,
         (select count(*) from referrals r where r.referrer_id = u.id and r.registered_user_id is not null)::int as referrals_registered
  from users u
  left join courses c on c.id = u.course_id
  left join users rb on rb.id = u.referred_by
  where u.role = 'student'
  order by u.created_at desc`;

const REFERRALS_SQL = `
  select r.id, r.status, r.friend_name, r.friend_mobile, r.friend_email, c.code as course_code, r.note,
         u.full_name as referrer_name, u.student_id as referrer_student_id, u.mobile as referrer_mobile,
         nu.student_id as registered_student_id, r.registered_at, r.created_at, r.updated_at
  from referrals r
  join courses c on c.id = r.course_id
  join users u on u.id = r.referrer_id
  left join users nu on nu.id = r.registered_user_id
  order by r.created_at desc`;

const mapStudent = (s) => ({
  id: s.id,
  studentId: s.student_id,
  fullName: s.full_name,
  email: s.email,
  mobile: s.mobile,
  courseCode: s.course_code,
  referredByStudentId: s.referred_by_student_id,
  referredByName: s.referred_by_name,
  referralsMade: s.referrals_made,
  referralsRegistered: s.referrals_registered,
  createdAt: s.created_at
});

const mapAdminReferral = (r) => ({
  id: r.id,
  status: r.status,
  friendName: r.friend_name,
  friendMobile: r.friend_mobile,
  friendEmail: r.friend_email,
  courseCode: r.course_code,
  note: r.note,
  referrerName: r.referrer_name,
  referrerStudentId: r.referrer_student_id,
  referrerMobile: r.referrer_mobile,
  registeredStudentId: r.registered_student_id,
  registeredAt: r.registered_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at
});

admin.get('/students', wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q(STUDENTS_SQL));
  res.json(rows.map(mapStudent));
}));

admin.get('/referrals', wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q(REFERRALS_SQL));
  res.json(rows.map(mapAdminReferral));
}));

admin.patch('/referrals/:id', wrap(async (req, res) => {
  const status = req.body?.status;
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Referral not found.' });
  if (!REFERRAL_STATUSES.includes(status)) return bad(res, 'Choose a valid status.');
  const { rows } = await asCaller(req, (q) => q(
    'update referrals set status = $1, updated_at = now() where id = $2 returning id',
    [status, req.params.id]
  ));
  if (!rows.length) return res.status(404).json({ error: 'Referral not found.' });
  res.json({ id: rows[0].id, status });
}));

admin.get('/stats', wrap(async (req, res) => {
  const data = await asCaller(req, async (q) => {
    // One transaction on one connection, so the queries run one after another.
    const students = await q("select count(*)::int as n from users where role = 'student'");
    const newToday = await q("select count(*)::int as n from users where role = 'student' and created_at > now() - interval '1 day'");
    const referrals = await q('select status, count(*)::int as n from referrals group by status');
    const registered = await q('select count(*)::int as n from referrals where registered_user_id is not null');
    const paid = await q("select coalesce(sum(amount_inr), 0)::int as total from payments where status = 'paid'");
    return { students, newToday, referrals, registered, paid };
  });
  const byStatus = Object.fromEntries(REFERRAL_STATUSES.map((s) => [s, 0]));
  data.referrals.rows.forEach((r) => { byStatus[r.status] = r.n; });
  const totalReferrals = Object.values(byStatus).reduce((a, b) => a + b, 0);
  res.json({
    students: data.students.rows[0].n,
    studentsLast24h: data.newToday.rows[0].n,
    referralsTotal: totalReferrals,
    referralsByStatus: byStatus,
    referralsRegistered: data.registered.rows[0].n,
    feesCollectedInr: data.paid.rows[0].total
  });
}));

// CSV export. Cells that start with = + - @ are prefixed so spreadsheets do not run them as formulas.
function toCsv(rows, columns) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(([, label]) => cell(label)).join(','), ...rows.map((r) => columns.map(([key]) => cell(r[key])).join(','))].join('\r\n');
}

const EXPORTS = {
  students: {
    sql: STUDENTS_SQL,
    columns: [['student_id', 'Student ID'], ['full_name', 'Name'], ['email', 'Email'], ['mobile', 'Mobile'], ['course_code', 'Course'],
      ['referred_by_student_id', 'Referred by (ID)'], ['referred_by_name', 'Referred by'], ['referrals_made', 'Referrals made'],
      ['referrals_registered', 'Referrals registered'], ['created_at', 'Registered on']]
  },
  referrals: {
    sql: REFERRALS_SQL,
    columns: [['id', 'Referral ID'], ['status', 'Status'], ['friend_name', 'Friend'], ['friend_mobile', 'Friend mobile'], ['friend_email', 'Friend email'],
      ['course_code', 'Course'], ['note', 'Note'], ['referrer_name', 'Referred by'], ['referrer_student_id', 'Referrer ID'],
      ['referrer_mobile', 'Referrer mobile'], ['registered_student_id', 'Registered as'], ['registered_at', 'Registered on'], ['created_at', 'Referred on']]
  }
};

admin.get('/export/:table.csv', wrap(async (req, res) => {
  const spec = EXPORTS[req.params.table];
  if (!spec) return res.status(404).json({ error: 'Not found.' });
  const { rows } = await asCaller(req, (q) => q(spec.sql));
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rahini-${req.params.table}-${stamp}.csv"`);
  res.send('\uFEFF' + toCsv(rows, spec.columns));
}));
