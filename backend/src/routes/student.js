import { Router } from 'express';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { query, withContext } from '../db.js';
import { decrypt, emailIndex, encrypt, mobileIndex, normEmail, normMobile } from '../crypto.js';
import { hashPassword, passwordProblem, verifyPassword } from '../passwords.js';
import { revokeAllSessions, createSession } from '../sessions.js';
import { enqueueEmail } from '../jobs.js';
import { audit } from '../audit.js';
import { invalidateUser, requireAdmin, requireAuth, requireStudent } from '../authz.js';
import { idempotent, limit, priority } from '../limits.js';
import { EMAIL_RE, MOBILE_RE, bad, meta, str, wrap } from '../http.js';
import { publicUser } from '../users.js';
import { LEADS_SQL, leadsWhere, mapLead, studentLead as studentLeadView } from '../leads.js';
import { blockWhenPaused } from '../pause.js';

export const student = Router();
const asCaller = (req, fn) => withContext(req.user.ctx, req.user.sub, fn, req.user.institutionId);
const perUser = limit({ name: 'user', windowMs: 60000, max: 120, by: 'user' });

/* ---------- Public ---------- */
student.get('/courses', wrap(async (req, res) => {
  const { rows } = await query('select id, code, name, fee_inr from courses where active order by code');
  res.set('Cache-Control', 'public, max-age=300');
  res.json(rows.map((c) => ({ id: c.id, code: c.code, name: c.name, feeInr: c.fee_inr })));
}));

// Lets the sign-up form confirm a code before submitting. Says only valid or not.
student.get('/referral-codes/:code', blockWhenPaused, limit({ name: 'code-check', windowMs: 60000, max: 30 }), wrap(async (req, res) => {
  const code = str(req.params.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const { rows } = await withContext('auth', null, (q) => q(
    "select 1 from users where referral_code = $1 and role = 'student' and status = 'active' and not is_demo", [code]));
  const on = (await withContext('system', null, (q) => q("select value from app_settings where key = 'referral_program_enabled'"))).rows[0]?.value !== false;
  res.json({ valid: config.referralCodesEnabled && on && rows.length > 0 });
}));

/* ---------- Own profile ---------- */
student.get('/me', requireAuth, perUser, wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q('select * from users where id = $1', [req.user.sub]));
  if (!rows.length) return res.status(404).json({ error: 'Account not found.' });
  const u = rows[0];
  res.json({ user: publicUser(u, u.mobile_enc ? decrypt(u.mobile_enc) : null) });
}));

student.patch('/me', requireAuth, perUser, wrap(async (req, res) => {
  const fullName = str(req.body?.fullName, 120);
  const mobile = normMobile(req.body?.mobile);
  if (fullName.length < 2) return bad(res, 'Enter your full name.');
  if (!MOBILE_RE.test(mobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  const mBidx = mobileIndex(mobile);
  const out = await asCaller(req, async (q) => {
    await q('select pg_advisory_xact_lock(hashtext($1))', [`mobile:${mBidx}`]);
    await q.setContext('system', null);
    const taken = await q('select 1 from users where mobile_bidx = $1 and id <> $2', [mBidx, req.user.sub]);
    if (taken.rows.length) return { error: 'That mobile number is already used by another account.' };
    await q.setContext(req.user.ctx, req.user.sub);
    const { rows } = await q('update users set full_name = $1, mobile_enc = $2, mobile_bidx = $3 where id = $4 returning *',
      [fullName, encrypt(mobile), mBidx, req.user.sub]);
    return { user: rows[0] };
  });
  if (out.error) return bad(res, out.error, 409);
  res.json({ user: publicUser(out.user, mobile) });
}));

student.post('/me/password', requireAuth, limit({ name: 'pw-change', windowMs: 15 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  const current = req.body?.currentPassword;
  const next = req.body?.newPassword;
  const pw = passwordProblem(next);
  if (pw) return bad(res, pw);
  const u = (await asCaller(req, (q) => q('select * from users where id = $1', [req.user.sub]))).rows[0];
  const { ok } = await verifyPassword(u?.password_hash, String(current ?? ''));
  if (!ok) return bad(res, 'Your current password is not correct.');
  const hash = await hashPassword(next);
  const session = await withContext('auth', null, async (q) => {
    await q('update users set password_hash = $2, password_changed_at = now(), must_change_password = false where id = $1', [u.id, hash]);
    await revokeAllSessions(q, u.id);
    const fresh = (await q('select * from users where id = $1', [u.id])).rows[0];
    await enqueueEmail(q, 'password_changed', u.email, { name: u.full_name, when: new Date().toUTCString() });
    await audit(q, { actorId: u.id, actor: req.user.actor, action: 'password_changed', details: { role: req.user.role }, targetType: 'user', targetId: u.id, ip: req.ip });
    return createSession(q, fresh, meta(req)); // keep this device signed in, end the others
  });
  invalidateUser(u.id);
  res.json({ message: 'Password changed. You have been signed out on your other devices.', ...session });
}));

/* ---------- Notices ---------- */
student.get('/notices', requireAuth, perUser, wrap(async (req, res) => {
  const audiences = req.user.isStaff ? ['all', 'students', 'staff'] : ['all', 'students'];
  const { rows } = await query(
    'select id, title, body, audience, published_at from notices where audience = any($1) order by published_at desc limit 50', [audiences]);
  res.json(rows.map((n) => ({ id: n.id, title: n.title, body: n.body, audience: n.audience, publishedAt: n.published_at })));
}));

student.post('/notices', requireAuth, requireAdmin, wrap(async (req, res) => {
  const title = str(req.body?.title, 140);
  const body = str(req.body?.body, 4000);
  const audience = ['all', 'students', 'staff'].includes(req.body?.audience) ? req.body.audience : 'all';
  if (title.length < 3 || body.length < 3) return bad(res, 'Add a title and a message.');
  const { rows } = await asCaller(req, async (q) => {
    const r = await q('insert into notices (title, body, audience, created_by) values ($1, $2, $3, $4) returning *', [title, body, audience, req.user.sub]);
    await audit(q, { actorId: req.user.sub, actor: 'admin', action: 'notice_published', targetType: 'notice', targetId: r.rows[0].id, ip: req.ip });
    return r;
  });
  res.status(201).json({ notice: { id: rows[0].id, title, body, audience, publishedAt: rows[0].published_at } });
}));

/* ---------- Referral leads ("refer a friend" form) ---------- */
const studentLead = (r) => ({
  id: r.id, friendName: r.friend_name, courseCode: r.course_code, status: r.status,
  registered: Boolean(r.registered_user_id), createdAt: r.created_at
});

student.post('/referrals', requireAuth, requireStudent, priority('critical'),
  limit({ name: 'lead', windowMs: 60 * 60000, max: 20, by: 'user', message: 'You have sent many referrals in the last hour. Please try again later.' }),
  idempotent('lead'), wrap(async (req, res) => {
    const friendName = str(req.body?.friendName, 120);
    const friendMobile = normMobile(req.body?.friendMobile);
    const friendEmail = normEmail(req.body?.friendEmail);
    const courseId = str(req.body?.courseId, 20);
    const note = str(req.body?.note, 500);
    if (friendName.length < 2) return bad(res, "Enter your friend's full name.");
    if (!MOBILE_RE.test(friendMobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
    if (friendEmail && !EMAIL_RE.test(friendEmail)) return bad(res, 'Enter a valid email address or leave it blank.');
    const course = await query('select id, code from courses where id = $1 and active', [courseId]);
    if (!course.rows.length) return bad(res, 'Choose a course.');

    const mBidx = mobileIndex(friendMobile);
    const eBidx = friendEmail ? emailIndex(friendEmail) : null;
    const out = await asCaller(req, async (q) => {
      await q('select pg_advisory_xact_lock(hashtext($1))', [`lead:${mBidx}`]);
      const me = (await q('select full_name, student_id, mobile_enc, mobile_bidx, email from users where id = $1', [req.user.sub])).rows[0];
      if (me.mobile_bidx === mBidx || (eBidx && emailIndex(me.email) === eBidx)) return { error: 'You cannot refer yourself.' };
      await q.setContext('system', null);
      const registered = await q('select 1 from users where mobile_bidx = $1 or ($2::text is not null and email = $3) limit 1', [mBidx, eBidx, friendEmail || null]);
      if (registered.rows.length) return { error: 'This person already has a student account.', status: 409 };
      const dup = await q(`select 1 from referrals where friend_mobile_bidx = $1 and status not in ('closed') and registered_user_id is null limit 1`, [mBidx]);
      if (dup.rows.length) return { error: 'This person has already been referred. The admissions team will contact them.', status: 409 };
      await q.setContext(req.user.ctx, req.user.sub);
      const { rows } = await q(
        `insert into referrals (referrer_id, friend_name, friend_mobile_enc, friend_mobile_bidx, friend_email_enc, friend_email_bidx, course_id, note)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
        [req.user.sub, friendName, encrypt(friendMobile), mBidx, encrypt(friendEmail || null), eBidx, courseId, note || null]);
      return { lead: rows[0], me };
    });
    if (out.error) return bad(res, out.error, out.status || 400);

    const alertText = [
      'New referral from Rahini Student Portal', `Referral ID: ${out.lead.id}`,
      `Referred by: ${out.me.full_name} (${out.me.student_id})`, `Friend: ${friendName}`, `Mobile: ${friendMobile}`,
      friendEmail ? `Email: ${friendEmail}` : null, `Course: ${course.rows[0].code}`, note ? `Note: ${note}` : null
    ].filter(Boolean).join('\n');
    res.status(201).json({
      referral: studentLead({ ...out.lead, course_code: course.rows[0].code }),
      // Opens the student's own WhatsApp with the details they just typed.
      whatsappUrl: `https://wa.me/${config.adminWhatsapp}?text=${encodeURIComponent(alertText)}`
    });
  }));

student.get('/referrals', requireAuth, perUser, wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q(
    `select r.id, r.friend_name, r.status, r.registered_user_id, r.created_at, c.code as course_code
     from referrals r join courses c on c.id = r.course_id where r.referrer_id = $1 order by r.created_at desc limit 100`, [req.user.sub]));
  res.json(rows.map(studentLead));
}));

/** Students who registered with my code: first name and status only. */
student.get('/me/referrals', requireAuth, perUser, wrap(async (req, res) => {
  const rows = await asCaller(req, async (q) => {
    const regs = await q(`select id, referee_id, status, created_at from referral_registrations where referrer_id = $1 order by created_at desc limit 100`, [req.user.sub]);
    if (!regs.rows.length) return [];
    await q.setContext('system', null);
    const names = await q('select id, full_name from users where id = any($1)', [regs.rows.map((r) => r.referee_id)]);
    const byId = new Map(names.rows.map((n) => [n.id, n.full_name.split(/\s+/)[0]]));
    return regs.rows.map((r) => ({ id: r.id, firstName: byId.get(r.referee_id) || 'Student', status: r.status, registeredAt: r.created_at }));
  });
  const summary = { total: rows.length, approved: rows.filter((r) => r.status === 'approved').length, pending: rows.filter((r) => r.status === 'pending').length };
  res.json({ summary, items: rows });
}));

/**
 * The student's own referral report: only leads this student brought in
 * (registered friends and "Refer a friend" details). Read-only; no internal
 * remarks. Filtered by the signed-in student's id on the server.
 */
student.get('/me/referral-report', requireAuth, requireStudent, perUser, wrap(async (req, res) => {
  const params = [];
  const where = leadsWhere({ data: 'all', selfId: req.user.sub }, params);
  if (!params.includes(req.user.sub)) return res.status(500).json({ error: 'Something went wrong.' }); // never run unfiltered
  const { rows } = await withContext('system', null, (q) => q(LEADS_SQL(where, 'x.referral_at desc', 'limit 500'), params));
  const items = rows.map((r, i) => studentLeadView(mapLead(r, i)));
  res.json({ total: items.length, items });
}));

/* ---------- Fee payments (Razorpay, dormant until keys are set) ---------- */
const razorpayOn = () => Boolean(config.razorpayKeyId && config.razorpayKeySecret);

student.get('/payments', requireAuth, perUser, wrap(async (req, res) => {
  const { rows } = await asCaller(req, (q) => q(
    `select p.*, c.code as course_code from payments p join courses c on c.id = p.course_id
     where p.student_id = $1 order by p.created_at desc limit 100`, [req.user.sub]));
  res.json(rows.map((p) => ({ id: p.id, courseCode: p.course_code, amountInr: p.amount_inr, status: p.status, createdAt: p.created_at })));
}));

student.post('/payments/order', requireAuth, requireStudent, wrap(async (req, res) => {
  if (!razorpayOn()) return res.status(503).json({ error: 'Online fee payment is not set up yet. Please pay at the admissions office.' });
  const { rows } = await asCaller(req, (q) => q(
    'select u.course_id, c.fee_inr from users u join courses c on c.id = u.course_id where u.id = $1', [req.user.sub]));
  const feeInr = rows[0]?.fee_inr || 0;
  if (!feeInr) return bad(res, 'Your course fee is not set yet. Contact the admissions office.');
  const basic = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString('base64');
  const r = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: feeInr * 100, currency: 'INR', receipt: `fee_${req.user.sub.slice(0, 8)}_${Date.now()}` }),
    signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) return res.status(502).json({ error: 'Could not start the payment. Please try again.' });
  const order = await r.json();
  await asCaller(req, (q) => q('insert into payments (student_id, course_id, amount_inr, gateway_order_id) values ($1, $2, $3, $4)',
    [req.user.sub, rows[0].course_id, feeInr, order.id]));
  res.status(201).json({ orderId: order.id, amountPaise: order.amount, currency: order.currency, keyId: config.razorpayKeyId });
}));

student.post('/payments/verify', requireAuth, requireStudent, wrap(async (req, res) => {
  if (!razorpayOn()) return res.status(503).json({ error: 'Online fee payment is not set up yet.' });
  const orderId = str(req.body?.orderId, 100);
  const paymentId = str(req.body?.paymentId, 100);
  const signature = str(req.body?.signature, 200);
  const expected = crypto.createHmac('sha256', config.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  const valid = signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!valid) return bad(res, 'Payment could not be verified.');
  const { rows } = await asCaller(req, (q) => q(
    `update payments set status = 'paid', gateway_payment_id = $1 where gateway_order_id = $2 and student_id = $3 returning id, amount_inr`,
    [paymentId, orderId, req.user.sub]));
  if (!rows.length) return res.status(404).json({ error: 'Payment not found.' });
  res.json({ status: 'paid', amountInr: rows[0].amount_inr });
}));
