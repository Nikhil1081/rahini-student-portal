// Integration API for backend services, authenticated by application-issued
// API keys (created by the administrator). Contacts are masked here: full
// personal details are only available in the admin console.
import { Router } from 'express';
import { withContext } from '../db.js';
import { decryptSafe, maskMobile, mobileIndex, normMobile, normEmail, emailIndex, encrypt } from '../crypto.js';
import { requireApiKey } from '../apiKeys.js';
import { MOBILE_RE, EMAIL_RE, bad, str, wrap, pageParams } from '../http.js';
import { audit } from '../audit.js';

export const service = Router();
const sys = (fn) => withContext('system', null, fn);
const maskEmail = (e) => { const [u, d] = String(e).split('@'); return `${u.slice(0, 2)}***@${d}`; };

service.get('/stats', requireApiKey('stats:read'), wrap(async (req, res) => {
  const r = await sys(async (q) => (await q(`select
      (select count(*) from users where role = 'student')::int as students,
      (select count(*) from referral_registrations)::int as referral_registrations,
      (select count(*) from referral_registrations where status = 'approved')::int as approved_referrals,
      (select count(*) from referrals)::int as leads`)).rows[0]);
  res.json(r);
}));

service.get('/students', requireApiKey('students:read'), wrap(async (req, res) => {
  const p = pageParams(req, { registered: 'created_at' }, 'registered');
  const { rows } = await sys((q) => q(
    `select student_id, full_name, email, mobile_enc, course_id, status, created_at, count(*) over () as total
     from users where role = 'student' order by created_at desc limit $1 offset $2`, [p.pageSize, p.offset]));
  res.json({ page: p.page, pageSize: p.pageSize, total: Number(rows[0]?.total || 0), items: rows.map((r) => ({
    studentId: r.student_id, name: r.full_name, email: maskEmail(r.email), mobile: maskMobile(decryptSafe(r.mobile_enc) || ''),
    course: r.course_id, status: r.status, registeredAt: r.created_at })) });
}));

service.get('/referral-registrations', requireApiKey('referrals:read'), wrap(async (req, res) => {
  const p = pageParams(req, { registered: 'rr.created_at' }, 'registered');
  const { rows } = await sys((q) => q(
    `select rr.status, rr.created_at, n.student_id as new_id, n.full_name as new_name, r.student_id as ref_id, r.full_name as ref_name,
            count(*) over () as total
     from referral_registrations rr join users n on n.id = rr.referee_id join users r on r.id = rr.referrer_id
     order by rr.created_at desc limit $1 offset $2`, [p.pageSize, p.offset]));
  res.json({ page: p.page, pageSize: p.pageSize, total: Number(rows[0]?.total || 0), items: rows.map((r) => ({
    studentId: r.new_id, name: r.new_name, referrerStudentId: r.ref_id, referrerName: r.ref_name, status: r.status, registeredAt: r.created_at })) });
}));

/** Creates a referral lead on behalf of an existing student (for example from a website form). */
service.post('/leads', requireApiKey('referrals:write'), wrap(async (req, res) => {
  const referrerStudentId = str(req.body?.referrerStudentId, 30);
  const friendName = str(req.body?.friendName, 120);
  const friendMobile = normMobile(req.body?.friendMobile);
  const friendEmail = normEmail(req.body?.friendEmail);
  const courseId = str(req.body?.courseId, 20);
  if (friendName.length < 2 || !MOBILE_RE.test(friendMobile)) return bad(res, 'friendName and a valid friendMobile are required.');
  if (friendEmail && !EMAIL_RE.test(friendEmail)) return bad(res, 'friendEmail is not valid.');
  const out = await sys(async (q) => {
    const ref = (await q("select id from users where student_id = $1 and role = 'student' and status = 'active'", [referrerStudentId])).rows[0];
    if (!ref) return { status: 404, error: 'Referrer not found.' };
    const course = (await q('select id from courses where id = $1 and active', [courseId])).rows[0];
    if (!course) return { status: 400, error: 'Unknown courseId.' };
    const mBidx = mobileIndex(friendMobile);
    await q('select pg_advisory_xact_lock(hashtext($1))', [`lead:${mBidx}`]);
    const dup = await q(`select 1 from referrals where friend_mobile_bidx = $1 and status <> 'closed' and registered_user_id is null
                         union all select 1 from users where mobile_bidx = $1 limit 1`, [mBidx]);
    if (dup.rows.length) return { status: 409, error: 'This person is already referred or registered.' };
    const { rows } = await q(
      `insert into referrals (referrer_id, friend_name, friend_mobile_enc, friend_mobile_bidx, friend_email_enc, friend_email_bidx, course_id, note)
       values ($1, $2, $3, $4, $5, $6, $7, 'Created through the integration API') returning id`,
      [ref.id, friendName, encrypt(friendMobile), mBidx, encrypt(friendEmail || null), friendEmail ? emailIndex(friendEmail) : null, courseId]);
    await audit(q, { actor: `api_key:${req.apiKey.id}`, action: 'lead_created_via_api', targetType: 'referral', targetId: rows[0].id, ip: req.ip });
    return { id: rows[0].id };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.status(201).json(out);
}));
