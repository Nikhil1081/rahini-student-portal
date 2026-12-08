import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { query } from './db.js';

export const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\+?\d{10,13}$/;
const RESET_TTL_MS = 15 * 60 * 1000;
const GENERIC_RESET_MSG = 'If an account exists for this email, a 6-digit reset code has been created. It is valid for 15 minutes.';
const STAFF_ROLES = ['admissions', 'admin'];
const REFERRAL_STATUSES = ['new', 'contacted', 'enrolled', 'closed'];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, error) => res.status(400).json({ error });
const sha = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const normEmail = (v) => String(v || '').trim().toLowerCase();
const normMobile = (v) => String(v || '').replace(/[\s-]/g, '');

function validPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    return 'Use at least 8 characters, with a letter and a number.';
  }
  return null;
}

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '30d' });
}

function publicUser(u) {
  return {
    id: u.id,
    studentId: u.student_id,
    role: u.role,
    fullName: u.full_name,
    email: u.email,
    mobile: u.mobile,
    courseId: u.course_id,
    createdAt: u.created_at
  };
}

function mapReferral(r) {
  return {
    id: r.id,
    status: r.status,
    friendName: r.friend_name,
    friendMobile: r.friend_mobile,
    friendEmail: r.friend_email,
    courseId: r.course_id,
    courseCode: r.course_code,
    note: r.note,
    referrerName: r.referrer_name,
    referrerStudentId: r.referrer_student_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

/* ---------- Auth middleware ---------- */
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in.' });
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Your session has expired. Please log in again.' });
  }
}

function requireStaff(req, res, next) {
  if (!STAFF_ROLES.includes(req.user.role)) return res.status(403).json({ error: 'Staff access only.' });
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

  if (fullName.length < 2) return bad(res, 'Enter your full name.');
  if (!EMAIL_RE.test(email)) return bad(res, 'Enter a valid email address.');
  if (!MOBILE_RE.test(mobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  const pwProblem = validPassword(password);
  if (pwProblem) return bad(res, pwProblem);

  const course = await query('select id from courses where id = $1 and active', [courseId]);
  if (!course.rows.length) return bad(res, 'Choose a diploma course.');

  const exists = await query('select 1 from users where email = $1', [email]);
  if (exists.rows.length) return res.status(409).json({ error: 'An account with this email already exists. Log in or reset your password.' });

  const hash = await bcrypt.hash(password, 12);
  const { rows } = await query(
    `insert into users (student_id, full_name, email, mobile, course_id, password_hash)
     values ('RPMC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('student_number_seq')::text, 4, '0'), $1, $2, $3, $4, $5)
     returning *`,
    [fullName, email, mobile, courseId, hash]
  );
  res.status(201).json({ token: signToken(rows[0]), user: publicUser(rows[0]) });
}));

router.post('/auth/login', wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  const password = String(req.body?.password || '');
  const { rows } = await query('select * from users where email = $1', [email]);
  const user = rows[0];
  const ok = user && (await bcrypt.compare(password, user.password_hash));
  if (!ok) return res.status(401).json({ error: 'Email or password is incorrect.' });
  res.json({ token: signToken(user), user: publicUser(user) });
}));

router.post('/auth/forgot', wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  const { rows } = await query('select id from users where email = $1', [email]);
  if (rows.length) {
    const code = String(crypto.randomInt(100000, 1000000));
    await query(
      'update users set reset_code_hash = $1, reset_expires_at = $2 where id = $3',
      [sha(code), new Date(Date.now() + RESET_TTL_MS), rows[0].id]
    );
    // Production: send `code` by email or SMS here. Demo mode returns it so it can be tested.
    if (process.env.DEMO_SHOW_RESET_CODE === 'true') return res.json({ message: GENERIC_RESET_MSG, demoCode: code });
  }
  res.json({ message: GENERIC_RESET_MSG });
}));

router.post('/auth/reset', wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  const code = String(req.body?.code || '').trim();
  const password = req.body?.password;
  const { rows } = await query('select * from users where email = $1', [email]);
  const user = rows[0];
  if (!user || !user.reset_code_hash || user.reset_code_hash !== sha(code)) {
    return bad(res, 'The code is incorrect or has expired.');
  }
  if (new Date(user.reset_expires_at).getTime() < Date.now()) return bad(res, 'That code has expired. Request a new one.');
  const pwProblem = validPassword(password);
  if (pwProblem) return bad(res, pwProblem);
  const hash = await bcrypt.hash(password, 12);
  await query('update users set password_hash = $1, reset_code_hash = null, reset_expires_at = null where id = $2', [hash, user.id]);
  res.json({ message: 'Password updated. Log in with your new password.' });
}));

/* ---------- Profile ---------- */
router.get('/me', requireAuth, wrap(async (req, res) => {
  const { rows } = await query('select * from users where id = $1', [req.user.sub]);
  if (!rows.length) return res.status(404).json({ error: 'Account not found.' });
  res.json({ user: publicUser(rows[0]) });
}));

router.patch('/me', requireAuth, wrap(async (req, res) => {
  const fullName = String(req.body?.fullName || '').trim();
  const mobile = normMobile(req.body?.mobile);
  if (fullName.length < 2) return bad(res, 'Enter your full name.');
  if (!MOBILE_RE.test(mobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  const { rows } = await query(
    'update users set full_name = $1, mobile = $2 where id = $3 returning *',
    [fullName, mobile, req.user.sub]
  );
  res.json({ user: publicUser(rows[0]) });
}));

/* ---------- Notices ---------- */
router.get('/notices', requireAuth, wrap(async (req, res) => {
  const audiences = STAFF_ROLES.includes(req.user.role) ? ['all', 'students', 'staff'] : ['all', 'students'];
  const { rows } = await query(
    'select id, title, body, audience, published_at from notices where audience = any($1) order by published_at desc limit 50',
    [audiences]
  );
  res.json(rows.map((n) => ({ id: n.id, title: n.title, body: n.body, audience: n.audience, publishedAt: n.published_at })));
}));

router.post('/notices', requireAuth, requireStaff, wrap(async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const body = String(req.body?.body || '').trim();
  const audience = ['all', 'students', 'staff'].includes(req.body?.audience) ? req.body.audience : 'all';
  if (title.length < 3 || body.length < 3) return bad(res, 'Add a title and a message.');
  const { rows } = await query(
    'insert into notices (title, body, audience, created_by) values ($1, $2, $3, $4) returning *',
    [title, body, audience, req.user.sub]
  );
  res.status(201).json({ notice: { id: rows[0].id, title, body, audience, publishedAt: rows[0].published_at } });
}));

/* ---------- Referrals ---------- */
router.post('/referrals', requireAuth, wrap(async (req, res) => {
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

  const { rows } = await query(
    `insert into referrals (referrer_id, friend_name, friend_mobile, friend_email, course_id, note)
     values ($1, $2, $3, $4, $5, $6) returning *`,
    [req.user.sub, friendName, friendMobile, friendEmail || null, courseId, note || null]
  );
  const referral = rows[0];

  const who = await query('select full_name, student_id, mobile from users where id = $1', [req.user.sub]);
  const ref = who.rows[0];
  const alertText = [
    'New referral from Rahini Student Portal',
    `Referral ID: ${referral.id}`,
    `Referred by: ${ref.full_name} (${ref.student_id || 'staff'})`,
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
    referral: mapReferral({ ...referral, course_code: course.rows[0].code, referrer_name: ref.full_name, referrer_student_id: ref.student_id }),
    // Tap-to-send fallback: opens WhatsApp with the lead already written.
    whatsappUrl: `https://wa.me/${process.env.ADMIN_WHATSAPP || '919945344559'}?text=${encodeURIComponent(alertText)}`
  });
}));

router.get('/referrals', requireAuth, wrap(async (req, res) => {
  const isStaff = STAFF_ROLES.includes(req.user.role);
  const all = isStaff && req.query.scope === 'all';
  const params = [];
  let where = '';
  if (!all) {
    params.push(req.user.sub);
    where = 'where r.referrer_id = $1';
  }
  const { rows } = await query(
    `select r.*, c.code as course_code, u.full_name as referrer_name, u.student_id as referrer_student_id
     from referrals r
     join courses c on c.id = r.course_id
     join users u on u.id = r.referrer_id
     ${where}
     order by r.created_at desc
     limit 200`,
    params
  );
  res.json(rows.map(mapReferral));
}));

router.patch('/referrals/:id', requireAuth, requireStaff, wrap(async (req, res) => {
  const status = req.body?.status;
  if (!REFERRAL_STATUSES.includes(status)) return bad(res, 'Choose a valid status.');
  const { rows } = await query(
    'update referrals set status = $1, updated_at = now() where id = $2 returning id',
    [status, req.params.id]
  );
  if (!rows.length) return res.status(404).json({ error: 'Referral not found.' });
  res.json({ id: rows[0].id, status });
}));

/* ---------- Fee payments (Razorpay) ---------- */
function razorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

router.get('/payments', requireAuth, wrap(async (req, res) => {
  const isStaff = STAFF_ROLES.includes(req.user.role);
  const { rows } = isStaff
    ? await query(
        `select p.*, c.code as course_code, u.full_name as student_name, u.student_id
         from payments p join courses c on c.id = p.course_id join users u on u.id = p.student_id
         order by p.created_at desc limit 200`)
    : await query(
        `select p.*, c.code as course_code, u.full_name as student_name, u.student_id
         from payments p join courses c on c.id = p.course_id join users u on u.id = p.student_id
         where p.student_id = $1 order by p.created_at desc limit 200`, [req.user.sub]);
  res.json(rows.map((p) => ({
    id: p.id,
    courseCode: p.course_code,
    studentName: p.student_name,
    studentId: p.student_id,
    amountInr: p.amount_inr,
    status: p.status,
    createdAt: p.created_at
  })));
}));

router.post('/payments/order', requireAuth, wrap(async (req, res) => {
  if (!razorpayConfigured()) return res.status(503).json({ error: 'Online fee payment is not set up yet. Please pay at the admissions office.' });

  const { rows } = await query(
    `select u.course_id, c.fee_inr from users u join courses c on c.id = u.course_id where u.id = $1`,
    [req.user.sub]
  );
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
  await query(
    'insert into payments (student_id, course_id, amount_inr, gateway_order_id) values ($1, $2, $3, $4)',
    [req.user.sub, rows[0].course_id, feeInr, order.id]
  );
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
  const { rows } = await query(
    `update payments set status = 'paid', gateway_payment_id = $1
     where gateway_order_id = $2 and student_id = $3 returning id, amount_inr`,
    [paymentId, orderId, req.user.sub]
  );
  if (!rows.length) return res.status(404).json({ error: 'Payment not found.' });
  res.json({ status: 'paid', amountInr: rows[0].amount_inr });
}));

/* ---------- Staff summary ---------- */
router.get('/admin/stats', requireAuth, requireStaff, wrap(async (req, res) => {
  const [students, referrals, paid] = await Promise.all([
    query("select count(*)::int as n from users where role = 'student'"),
    query('select status, count(*)::int as n from referrals group by status'),
    query("select coalesce(sum(amount_inr), 0)::int as total from payments where status = 'paid'")
  ]);
  const byStatus = Object.fromEntries(REFERRAL_STATUSES.map((s) => [s, 0]));
  referrals.rows.forEach((r) => { byStatus[r.status] = r.n; });
  res.json({ students: students.rows[0].n, referralsByStatus: byStatus, feesCollectedInr: paid.rows[0].total });
}));
