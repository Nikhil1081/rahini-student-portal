// Administrator-only API. Every route here passes requireAuth + requireAdmin
// (role 'admin' AND the configured admin email, checked in the database), and
// runs its queries in the 'admin' row-level security context.
import { Router } from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { withContext } from '../db.js';
import { decryptSafe, encrypt, decrypt, mobileIndex } from '../crypto.js';
import { enqueueEmail, queueStats } from '../jobs.js';
import { verifySmtp, sendTemplate } from '../mailer.js';
import { audit } from '../audit.js';
import { healthReport } from '../monitor.js';
import { requireAdmin, requireAuth, invalidateUser } from '../authz.js';
import { limit, priority } from '../limits.js';
import { UUID_RE, bad, likeTerm, pageParams, str, wrap } from '../http.js';
import { referralLink } from '../users.js';
import { isAdminRow, revokeAllSessions } from '../sessions.js';
import { issueEmailToken, resetUrl, verifyUrl } from './auth.js';
import { toCsv, toPdf, toXlsx } from '../exporters.js';
import { API_SCOPES, generateApiKey } from '../apiKeys.js';
import { newSecret, otpauthUri, verifyCode } from '../totp.js';
import { clearPauseCache, pauseState } from '../pause.js';
import { demoStatus, removeDemoData, seedDemoData } from '../demo.js';
import { roleOf } from '../sessions.js';
import { hashPassword } from '../passwords.js';
import { randomToken } from '../crypto.js';

export const admin = Router();
admin.use(requireAuth, requireAdmin, limit({ name: 'admin', windowMs: 60000, max: 600, by: 'user' }));

const asAdmin = (req, fn) => withContext('admin', req.user.sub, fn);
const actor = (req) => ({ actorId: req.user.sub, actor: 'admin', ip: req.ip });
const heavy = priority('heavy');

/* =====================================================================
   TABLE 1: existing students / referrers
   ===================================================================== */
const STUDENT_SORT = {
  registered: 'u.created_at', name: 'lower(u.full_name)', studentId: 'u.student_id',
  total: 'coalesce(reg.total, 0)', successful: 'coalesce(reg.approved, 0)', pending: 'coalesce(reg.pending, 0)', status: 'u.status'
};

function studentFilters(req, params) {
  const where = ["u.role = 'student'", req.query.data === 'all' ? 'true' : req.query.data === 'demo' ? 'u.is_demo' : 'not u.is_demo'];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const q = str(req.query.q, 100);
  if (q) {
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 10) add('u.mobile_bidx = ?', mobileIndex(digits));
    else {
      params.push(likeTerm(q.toLowerCase()));
      const p = `$${params.length}`;
      where.push(`(lower(u.full_name) like ${p} or lower(u.email) like ${p} or lower(u.student_id) like ${p} or lower(coalesce(u.referral_code, '')) like ${p})`);
    }
  }
  if (['active', 'suspended'].includes(req.query.status)) add('u.status = ?', req.query.status);
  if (req.query.verified === 'yes') where.push('u.email_verified_at is not null');
  if (req.query.verified === 'no') where.push('u.email_verified_at is null');
  if (req.query.hasReferrals === 'yes') where.push('coalesce(reg.total, 0) > 0');
  if (req.query.course) add('u.course_id = ?', str(req.query.course, 20));
  return where.join(' and ');
}

const STUDENTS_SQL = (where, order, tail) => `
  with reg as (
    select referrer_id, count(*)::int as total,
           count(*) filter (where status = 'approved')::int as approved,
           count(*) filter (where status = 'pending')::int as pending,
           count(*) filter (where status = 'rejected')::int as rejected
    from referral_registrations group by referrer_id)
  select u.id, u.student_id, u.full_name, u.email, u.mobile_enc, u.referral_code, u.created_at, u.status,
         u.email_verified_at, u.last_login_at, c.code as course_code,
         coalesce(reg.total, 0) as total, coalesce(reg.approved, 0) as approved, coalesce(reg.pending, 0) as pending,
         coalesce(reg.rejected, 0) as rejected, count(*) over () as total_count
  from users u
  left join reg on reg.referrer_id = u.id
  left join courses c on c.id = u.course_id
  where ${where}
  order by ${order}, u.id
  ${tail}`;

const mapStudent = (r, i, offset = 0) => ({
  serial: offset + i + 1,
  id: r.id,
  studentId: r.student_id,
  name: r.full_name,
  email: r.email,
  phone: decryptSafe(r.mobile_enc),
  referralCode: r.referral_code,
  referralLink: referralLink(r.referral_code),
  totalReferred: r.total,
  successfulReferrals: r.approved,
  pendingReferrals: r.pending,
  rejectedReferrals: r.rejected,
  registeredAt: r.created_at,
  accountStatus: r.status,
  emailVerified: Boolean(r.email_verified_at),
  courseCode: r.course_code,
  lastLoginAt: r.last_login_at
});

admin.get('/students', wrap(async (req, res) => {
  const p = pageParams(req, STUDENT_SORT, 'registered');
  const params = [];
  const where = studentFilters(req, params);
  params.push(p.pageSize, p.offset);
  const { rows } = await asAdmin(req, (q) => q(STUDENTS_SQL(where, p.orderBy, `limit $${params.length - 1} offset $${params.length}`), params));
  res.json({ page: p.page, pageSize: p.pageSize, sort: p.sort, dir: p.dir, total: Number(rows[0]?.total_count || 0), items: rows.map((r, i) => mapStudent(r, i, p.offset)) });
}));

admin.patch('/students/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Student not found.' });
  const status = req.body?.status;
  if (!['active', 'suspended'].includes(status)) return bad(res, 'Status must be active or suspended.');
  const out = await asAdmin(req, async (q) => {
    const { rows } = await q("update users set status = $2 where id = $1 and role = 'student' returning id", [req.params.id, status]);
    if (!rows.length) return null;
    if (status === 'suspended') await revokeAllSessions(q, req.params.id);
    await audit(q, { ...actor(req), action: status === 'suspended' ? 'student_suspended' : 'student_activated', targetType: 'user', targetId: req.params.id });
    return rows[0];
  });
  if (!out) return res.status(404).json({ error: 'Student not found.' });
  invalidateUser(req.params.id);
  res.json({ id: req.params.id, status });
}));

/** A reset link the administrator can pass on by hand (for example before email is configured). */
admin.post('/students/:id/reset-link', limit({ name: 'admin-reset-link', windowMs: 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Student not found.' });
  const out = await asAdmin(req, async (q) => {
    const u = (await q("select id, email, full_name from users where id = $1 and role = 'student'", [req.params.id])).rows[0];
    if (!u) return null;
    const token = await issueEmailToken(q, u.id, 'reset', `admin:${req.user.sub}`);
    await audit(q, { ...actor(req), action: 'reset_link_created', targetType: 'user', targetId: u.id });
    return { url: resetUrl(token) };
  });
  if (!out) return res.status(404).json({ error: 'Student not found.' });
  res.json({ ...out, expiresInMinutes: 15, note: 'Share this link only with the student. It works once.' });
}));

admin.post('/students/:id/resend-verification', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Student not found.' });
  const out = await asAdmin(req, async (q) => {
    const u = (await q("select id, email, full_name, email_verified_at from users where id = $1 and role = 'student'", [req.params.id])).rows[0];
    if (!u) return null;
    if (u.email_verified_at) return { already: true };
    const token = await issueEmailToken(q, u.id, 'verify', `admin:${req.user.sub}`);
    await enqueueEmail(q, 'verify_email', u.email, { name: u.full_name, url: verifyUrl(token) });
    await audit(q, { ...actor(req), action: 'verification_resent', targetType: 'user', targetId: u.id });
    return { queued: true };
  });
  if (!out) return res.status(404).json({ error: 'Student not found.' });
  res.json(out.already ? { message: 'Already verified.' } : { message: 'Verification email queued.' });
}));

/* =====================================================================
   TABLE 2: newly registered referral students
   ===================================================================== */
const REG_SORT = { registered: 'rr.created_at', name: 'lower(n.full_name)', status: 'rr.status', referrer: 'lower(r.full_name)', studentId: 'n.student_id' };

function regFilters(req, params) {
  const where = [req.query.data === 'all' ? 'true' : req.query.data === 'demo' ? 'rr.is_demo' : 'not rr.is_demo'];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const q = str(req.query.q, 100);
  if (q) {
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 10) {
      params.push(mobileIndex(digits));
      where.push(`(n.mobile_bidx = $${params.length} or r.mobile_bidx = $${params.length})`);
    } else {
      params.push(likeTerm(q.toLowerCase()));
      const p = `$${params.length}`;
      where.push(`(lower(n.full_name) like ${p} or lower(n.email) like ${p} or lower(n.student_id) like ${p}
                   or lower(r.full_name) like ${p} or lower(r.email) like ${p} or lower(coalesce(rr.code_used, '')) like ${p})`);
    }
  }
  if (['pending', 'approved', 'rejected'].includes(req.query.status)) add('rr.status = ?', req.query.status);
  if (req.query.verified === 'yes') where.push('n.email_verified_at is not null');
  if (req.query.verified === 'no') where.push('n.email_verified_at is null');
  if (req.query.referrerId && UUID_RE.test(req.query.referrerId)) add('rr.referrer_id = ?', req.query.referrerId);
  if (['code', 'lead_match', 'legacy'].includes(req.query.source)) add('rr.source = ?', req.query.source);
  return where.join(' and ');
}

const REGS_SQL = (where, order, tail) => `
  select rr.id, rr.status, rr.code_used, rr.source, rr.created_at, rr.decided_at, rr.decision_note,
         n.id as new_id, n.student_id as new_student_id, n.full_name as new_name, n.email as new_email, n.mobile_enc as new_mobile,
         n.email_verified_at as new_verified, n.created_at as new_created, n.status as new_status,
         r.id as ref_id, r.student_id as ref_student_id, r.full_name as ref_name, r.email as ref_email, r.mobile_enc as ref_mobile,
         count(*) over () as total_count
  from referral_registrations rr
  join users n on n.id = rr.referee_id
  join users r on r.id = rr.referrer_id
  where ${where}
  order by ${order}, rr.id
  ${tail}`;

const mapReg = (r, i, offset = 0) => ({
  serial: offset + i + 1,
  id: r.id,
  studentId: r.new_student_id,
  studentUserId: r.new_id,
  newStudentName: r.new_name,
  email: r.new_email,
  phone: decryptSafe(r.new_mobile),
  referrerId: r.ref_id,
  referrerStudentId: r.ref_student_id,
  referredByName: r.ref_name,
  referrerEmail: r.ref_email,
  referrerPhone: decryptSafe(r.ref_mobile),
  referralCodeUsed: r.code_used || (r.source === 'lead_match' ? 'Matched lead' : r.source === 'legacy' ? 'Earlier record' : ''),
  source: r.source,
  registeredAt: r.new_created,
  verificationStatus: r.new_verified ? 'verified' : 'unverified',
  referralStatus: r.status,
  decidedAt: r.decided_at,
  decisionNote: r.decision_note,
  accountStatus: r.new_status
});

admin.get('/referral-registrations', wrap(async (req, res) => {
  const p = pageParams(req, REG_SORT, 'registered');
  const params = [];
  const where = regFilters(req, params);
  params.push(p.pageSize, p.offset);
  const { rows } = await asAdmin(req, (q) => q(REGS_SQL(where, p.orderBy, `limit $${params.length - 1} offset $${params.length}`), params));
  res.json({ page: p.page, pageSize: p.pageSize, sort: p.sort, dir: p.dir, total: Number(rows[0]?.total_count || 0), items: rows.map((r, i) => mapReg(r, i, p.offset)) });
}));

async function decide(req, res, status) {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Referral not found.' });
  const note = str(req.body?.note, 300) || null;
  const out = await asAdmin(req, async (q) => {
    const rr = (await q(
      `select rr.*, n.full_name as new_name, n.email_verified_at, r.full_name as ref_name, r.email as ref_email
       from referral_registrations rr join users n on n.id = rr.referee_id join users r on r.id = rr.referrer_id
       where rr.id = $1 for update of rr`, [req.params.id])).rows[0];
    if (!rr) return { status: 404, error: 'Referral not found.' };
    if (rr.status !== 'pending') return { status: 409, error: `This referral was already ${rr.status}.` };
    if (status === 'approved') {
      const needVerified = (await q("select value from app_settings where key = 'require_verified_email_for_approval'")).rows[0]?.value === true;
      if (needVerified && !rr.email_verified_at) return { status: 409, error: 'The new student has not confirmed their email yet.' };
    }
    await q('update referral_registrations set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1',
      [rr.id, status, req.user.sub, note]);
    await enqueueEmail(q, status === 'approved' ? 'referral_approved' : 'referral_rejected', rr.ref_email,
      { name: rr.ref_name, friendName: rr.new_name, reason: note });
    await audit(q, { ...actor(req), action: `referral_${status}`, targetType: 'referral_registration', targetId: rr.id, details: note ? { note } : {} });
    return { ok: true };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ id: req.params.id, status });
}
admin.post('/referral-registrations/:id/approve', wrap((req, res) => decide(req, res, 'approved')));
admin.post('/referral-registrations/:id/reject', wrap((req, res) => decide(req, res, 'rejected')));

/* =====================================================================
   Referral leads (the "refer a friend" form submissions)
   ===================================================================== */
const LEAD_SORT = { created: 'l.created_at', status: 'l.status', friend: 'lower(l.friend_name)', referrer: 'lower(u.full_name)' };
const LEADS_SQL = (where, order, tail) => `
  select l.id, l.status, l.friend_name, l.friend_mobile_enc, l.friend_email_enc, l.note, l.created_at, l.updated_at, l.registered_at,
         c.code as course_code, u.full_name as referrer_name, u.student_id as referrer_student_id, u.mobile_enc as referrer_mobile,
         n.student_id as registered_student_id, count(*) over () as total_count
  from referrals l join courses c on c.id = l.course_id join users u on u.id = l.referrer_id
  left join users n on n.id = l.registered_user_id
  where ${where} order by ${order}, l.id ${tail}`;

function leadFilters(req, params) {
  const where = ['not u.is_demo'];
  const q = str(req.query.q, 100);
  if (q) {
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 10) { params.push(mobileIndex(digits)); where.push(`l.friend_mobile_bidx = $${params.length}`); }
    else { params.push(likeTerm(q.toLowerCase())); where.push(`(lower(l.friend_name) like $${params.length} or lower(u.full_name) like $${params.length})`); }
  }
  if (['new', 'contacted', 'registered', 'enrolled', 'closed'].includes(req.query.status)) { params.push(req.query.status); where.push(`l.status = $${params.length}`); }
  return where.join(' and ');
}
const mapLead = (r, i, offset = 0) => ({
  serial: offset + i + 1, id: r.id, status: r.status, friendName: r.friend_name, friendMobile: decryptSafe(r.friend_mobile_enc),
  friendEmail: decryptSafe(r.friend_email_enc), courseCode: r.course_code, note: r.note, referrerName: r.referrer_name,
  referrerStudentId: r.referrer_student_id, referrerMobile: decryptSafe(r.referrer_mobile), registeredStudentId: r.registered_student_id,
  createdAt: r.created_at, updatedAt: r.updated_at
});

admin.get('/leads', wrap(async (req, res) => {
  const p = pageParams(req, LEAD_SORT, 'created');
  const params = [];
  const where = leadFilters(req, params);
  params.push(p.pageSize, p.offset);
  const { rows } = await asAdmin(req, (q) => q(LEADS_SQL(where, p.orderBy, `limit $${params.length - 1} offset $${params.length}`), params));
  res.json({ page: p.page, pageSize: p.pageSize, total: Number(rows[0]?.total_count || 0), items: rows.map((r, i) => mapLead(r, i, p.offset)) });
}));

const updateLead = wrap(async (req, res) => {
  const status = req.body?.status;
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Referral not found.' });
  if (!['new', 'contacted', 'registered', 'enrolled', 'closed'].includes(status)) return bad(res, 'Choose a valid status.');
  const ok = await asAdmin(req, async (q) => {
    const { rows } = await q('update referrals set status = $1, updated_at = now() where id = $2 returning id', [status, req.params.id]);
    if (rows.length) await audit(q, { ...actor(req), action: 'lead_status', targetType: 'referral', targetId: req.params.id, details: { status } });
    return rows.length > 0;
  });
  if (!ok) return res.status(404).json({ error: 'Referral not found.' });
  res.json({ id: req.params.id, status });
});
admin.patch('/leads/:id', updateLead);
admin.patch('/referrals/:id', updateLead); // path used by older app builds

/* =====================================================================
   Exports: CSV, Excel, PDF (same filters as the tables)
   ===================================================================== */
const EXPORTS = {
  students: {
    title: 'Existing students and referrers',
    sql: (req, params) => STUDENTS_SQL(studentFilters(req, params), pageParams(req, STUDENT_SORT, 'registered').orderBy, 'limit 50000'),
    map: mapStudent,
    columns: [['serial', 'S.No', 6], ['studentId', 'Student ID', 14], ['name', 'Student name', 20], ['email', 'Email', 26], ['phone', 'Phone', 14],
      ['referralCode', 'Referral code', 11], ['referralLink', 'Referral link', 30], ['totalReferred', 'Total referred', 9], ['successfulReferrals', 'Successful', 9],
      ['pendingReferrals', 'Pending', 8], ['registeredAt', 'Registered', 15], ['accountStatus', 'Status', 9]]
  },
  'referral-registrations': {
    title: 'Newly registered referral students',
    sql: (req, params) => REGS_SQL(regFilters(req, params), pageParams(req, REG_SORT, 'registered').orderBy, 'limit 50000'),
    map: mapReg,
    columns: [['serial', 'S.No', 6], ['studentId', 'Student ID', 14], ['newStudentName', 'New student', 18], ['email', 'Email', 24], ['phone', 'Phone', 13],
      ['referredByName', 'Referred by', 18], ['referrerEmail', "Referrer's email", 24], ['referrerPhone', "Referrer's phone", 13],
      ['referralCodeUsed', 'Code used', 11], ['registeredAt', 'Registered', 15], ['verificationStatus', 'Verification', 10], ['referralStatus', 'Referral status', 10]]
  },
  leads: {
    title: 'Referral leads',
    sql: (req, params) => LEADS_SQL(leadFilters(req, params), 'l.created_at desc', 'limit 50000'),
    map: mapLead,
    columns: [['serial', 'S.No', 6], ['friendName', 'Friend', 18], ['friendMobile', 'Mobile', 13], ['friendEmail', 'Email', 24], ['courseCode', 'Course', 8],
      ['referrerName', 'Referred by', 18], ['referrerStudentId', 'Referrer ID', 14], ['status', 'Status', 10], ['registeredStudentId', 'Registered as', 14], ['createdAt', 'Referred on', 15]]
  }
};

async function sendExport(res, { table, format, query, userId, ip }) {
  const spec = EXPORTS[table];
  if (!spec || !['csv', 'xlsx', 'pdf'].includes(format)) return res.status(404).json({ error: 'Not found.' });
  const fakeReq = { query: query || {} };
  const params = [];
  const sql = spec.sql(fakeReq, params);
  const rows = await withContext('admin', userId, async (q) => {
    const r = await q(sql, params);
    await audit(q, { actorId: userId, actor: 'admin', ip, action: 'data_export', targetType: table, details: { format, rows: r.rows.length, filters: query || {} } });
    return r.rows;
  });
  const items = rows.map((r, i) => spec.map(r, i, 0));
  const columns = spec.columns.map(([key, label, width]) => ({ key, label, width }));
  const name = `rahini-${table}-${new Date().toISOString().slice(0, 10)}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  if (format === 'csv') return res.type('text/csv; charset=utf-8').send(toCsv(columns, items));
  if (format === 'xlsx') return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await toXlsx(spec.title, columns, items));
  return res.type('application/pdf').send(await toPdf(spec.title, columns, items));
}

const FILTER_KEYS = ['q', 'status', 'verified', 'hasReferrals', 'course', 'referrerId', 'source', 'sort', 'dir'];
const pickFilters = (src) => Object.fromEntries(FILTER_KEYS.filter((k) => src?.[k] !== undefined && src[k] !== '').map((k) => [k, str(src[k], 100)]));

admin.get('/export/:table.:format', heavy, limit({ name: 'export', windowMs: 10 * 60000, max: 20, by: 'user' }), wrap((req, res) =>
  sendExport(res, { table: req.params.table, format: req.params.format, query: pickFilters(req.query), userId: req.user.sub, ip: req.ip })));

/**
 * A browser on a phone cannot send the login header when it downloads a file,
 * so the app asks for a one-time link valid for 2 minutes, bound to this admin.
 */
admin.post('/export-link', limit({ name: 'export-link', windowMs: 10 * 60000, max: 20, by: 'user' }), wrap(async (req, res) => {
  const table = str(req.body?.table, 40);
  const format = str(req.body?.format, 5);
  if (!EXPORTS[table] || !['csv', 'xlsx', 'pdf'].includes(format)) return bad(res, 'Unknown export.');
  const jti = crypto.randomUUID();
  const token = jwt.sign({ sub: req.user.sub, purpose: 'export', table, format, query: pickFilters(req.body?.filters), jti }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '2m' });
  res.json({ url: `${config.apiPublicUrl}/api/download/${token}`, expiresInSeconds: 120 });
}));

const usedExportTokens = new Map();
export const download = Router();
download.get('/:token', heavy, limit({ name: 'download', windowMs: 60000, max: 20 }), wrap(async (req, res) => {
  let p;
  try { p = jwt.verify(req.params.token, config.jwtSecret, { algorithms: ['HS256'] }); } catch { return res.status(410).type('text').send('This download link has expired. Create a new one in the app.'); }
  if (p.purpose !== 'export' || usedExportTokens.has(p.jti)) return res.status(410).type('text').send('This download link has already been used.');
  const u = (await withContext('system', null, (q) => q('select role, email, status, mfa_enabled_at from users where id = $1', [p.sub]))).rows[0];
  if (!u || !isAdminRow(u) || u.status !== 'active' || (config.adminRequireMfa && !u.mfa_enabled_at)) return res.status(403).type('text').send('Administrator access only.');
  usedExportTokens.set(p.jti, Date.now());
  for (const [k, t] of usedExportTokens) if (Date.now() - t > 300000) usedExportTokens.delete(k);
  return sendExport(res, { table: p.table, format: p.format, query: p.query, userId: p.sub, ip: req.ip });
}));

/* =====================================================================
   Analytics, health, audit, security
   ===================================================================== */
admin.get('/stats', wrap(async (req, res) => {
  const data = await asAdmin(req, async (q) => {
    const totals = (await q(`select
        count(*) filter (where role = 'student')::int as students,
        count(*) filter (where role = 'student' and created_at > now() - interval '24 hours')::int as students_24h,
        count(*) filter (where role = 'student' and created_at > now() - interval '7 days')::int as students_7d,
        count(*) filter (where role = 'student' and email_verified_at is not null)::int as verified,
        count(*) filter (where role = 'student' and status = 'suspended')::int as suspended
      from users where not is_demo`)).rows[0];
    const regs = (await q(`select status, count(*)::int as n from referral_registrations where not is_demo group by status`)).rows;
    const leads = (await q(`select status, count(*)::int as n from referrals group by status`)).rows;
    const daily = (await q(`select d::date as day, coalesce(u.n, 0)::int as registrations, coalesce(r.n, 0)::int as referred
        from generate_series(current_date - 29, current_date, interval '1 day') d
        left join (select created_at::date as day, count(*) as n from users where role = 'student' and not is_demo group by 1) u on u.day = d::date
        left join (select created_at::date as day, count(*) as n from referral_registrations where not is_demo group by 1) r on r.day = d::date
        order by 1`)).rows;
    const top = (await q(`select u.student_id, u.full_name, count(*)::int as total, count(*) filter (where rr.status = 'approved')::int as approved
        from referral_registrations rr join users u on u.id = rr.referrer_id where not rr.is_demo group by u.id order by approved desc, total desc limit 10`)).rows;
    const paid = (await q("select coalesce(sum(amount_inr), 0)::int as total from payments where status = 'paid'")).rows[0].total;
    return { totals, regs, leads, daily, top, paid };
  });
  const byStatus = (rows, keys) => Object.fromEntries(keys.map((k) => [k, rows.find((r) => r.status === k)?.n || 0]));
  const rb = byStatus(data.regs, ['pending', 'approved', 'rejected']);
  const lb = byStatus(data.leads, ['new', 'contacted', 'registered', 'enrolled', 'closed']);
  const leadTotal = Object.values(lb).reduce((a, b) => a + b, 0);
  res.json({
    students: data.totals.students, studentsLast24h: data.totals.students_24h, studentsLast7d: data.totals.students_7d,
    emailVerified: data.totals.verified, suspended: data.totals.suspended,
    referralRegistrations: { ...rb, total: rb.pending + rb.approved + rb.rejected },
    leads: { ...lb, total: leadTotal, conversionRate: leadTotal ? (lb.registered + lb.enrolled) / leadTotal : 0 },
    daily: data.daily, topReferrers: data.top.map((t) => ({ studentId: t.student_id, name: t.full_name, total: t.total, approved: t.approved })),
    feesCollectedInr: data.paid,
    // Older app builds read these.
    referralsTotal: leadTotal, referralsByStatus: lb, referralsRegistered: rb.pending + rb.approved + rb.rejected
  });
}));

admin.get('/health', wrap(async (req, res) => res.json(await healthReport())));

admin.get('/audit', wrap(async (req, res) => {
  const p = pageParams(req, { created: 'created_at' }, 'created');
  const params = [];
  let where = 'true';
  if (req.query.action) { params.push(str(req.query.action, 60)); where = `action = $1`; }
  params.push(p.pageSize, p.offset);
  const { rows } = await asAdmin(req, (q) => q(
    `select id, actor, action, target_type, target_id, ip, details, created_at, count(*) over () as total_count
     from audit_log where ${where} order by created_at desc limit $${params.length - 1} offset $${params.length}`, params));
  res.json({ page: p.page, pageSize: p.pageSize, total: Number(rows[0]?.total_count || 0),
    items: rows.map(({ total_count, ...r }) => r) });
}));

admin.get('/logins', wrap(async (req, res) => {
  const p = pageParams(req, { created: 'e.created_at' }, 'created');
  const failedOnly = req.query.failed === 'yes';
  const { rows } = await asAdmin(req, (q) => q(
    `select e.id, e.success, e.reason, e.ip, e.user_agent, e.new_device, e.created_at, u.student_id, u.full_name, count(*) over () as total_count
     from login_events e left join users u on u.id = e.user_id
     where ${failedOnly ? 'not e.success' : 'true'} order by e.created_at desc limit $1 offset $2`, [p.pageSize, p.offset]));
  res.json({ page: p.page, pageSize: p.pageSize, total: Number(rows[0]?.total_count || 0), items: rows.map(({ total_count, ...r }) => r) });
}));

admin.get('/jobs', wrap(async (req, res) => {
  const status = ['queued', 'running', 'done', 'failed'].includes(req.query.status) ? req.query.status : 'failed';
  const out = await asAdmin(req, async (q) => ({
    stats: await queueStats(q),
    items: (await q(`select id, kind, payload->>'template' as template, status, attempts, max_attempts, run_at, last_error, created_at, finished_at
                     from jobs where status = $1 order by created_at desc limit 50`, [status])).rows
  }));
  res.json(out);
}));

admin.post('/jobs/:id/retry', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const ok = await asAdmin(req, async (q) => {
    const { rowCount } = await q("update jobs set status = 'queued', attempts = 0, run_at = now(), last_error = null where id = $1 and status = 'failed'", [id]);
    if (rowCount) await audit(q, { ...actor(req), action: 'job_retry', targetType: 'job', targetId: id });
    return rowCount > 0;
  });
  if (!ok) return res.status(404).json({ error: 'No failed job with that id.' });
  res.json({ id, status: 'queued' });
}));

admin.get('/email/status', wrap(async (req, res) => {
  const smtp = await verifySmtp();
  const queue = await asAdmin(req, (q) => queueStats(q));
  res.json({ smtp, queue, from: config.smtp.from || null, host: config.smtp.host || null });
}));

/** Sends one real email to the administrator to prove SMTP works. */
admin.post('/email/test', limit({ name: 'email-test', windowMs: 10 * 60000, max: 3, by: 'user' }), wrap(async (req, res) => {
  try {
    const id = await sendTemplate('admin_alert', config.adminNotifyEmail, { kind: 'Test email', severity: 'info', message: 'SMTP works: this message was delivered through your configured email account.', when: new Date().toISOString() });
    await asAdmin(req, (q) => audit(q, { ...actor(req), action: 'email_test_sent' }));
    res.json({ sent: true, messageId: id, to: config.adminNotifyEmail });
  } catch (err) {
    res.status(err.code === 'SMTP_NOT_CONFIGURED' ? 503 : 502).json({ sent: false, error: err.code === 'SMTP_NOT_CONFIGURED' ? 'SMTP is not configured on the server.' : `SMTP error: ${err.message}` });
  }
}));

/* ---------- Settings ---------- */
const SETTINGS = {
  service_paused: 'boolean',
  service_paused_message: 'string',
  referral_program_enabled: 'boolean',
  require_verified_email_for_approval: 'boolean',
  notify_admin_on_registration: 'boolean'
};
admin.get('/settings', wrap(async (req, res) => {
  const { rows } = await asAdmin(req, (q) => q('select key, value, updated_at from app_settings where key = any($1)', [Object.keys(SETTINGS)]));
  const ps = await pauseState();
  res.json({ service_paused: false, service_paused_message: ps.message, ...Object.fromEntries(rows.map((r) => [r.key, r.value])),
    service_paused_by_environment: ps.source === 'environment' });
}));
admin.patch('/settings', wrap(async (req, res) => {
  const changes = Object.entries(req.body || {}).filter(([k, v]) => SETTINGS[k] && typeof v === SETTINGS[k])
    .map(([k, v]) => [k, typeof v === 'string' ? v.trim().slice(0, 300) : v]);
  if (!changes.length) return bad(res, 'No valid settings in the request.');
  await asAdmin(req, async (q) => {
    for (const [k, v] of changes) {
      await q(`insert into app_settings (key, value, updated_by) values ($1, $2, $3)
               on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`, [k, JSON.stringify(v), req.user.sub]);
    }
    await audit(q, { ...actor(req), action: 'settings_changed', details: Object.fromEntries(changes) });
    const paused = changes.find(([k]) => k === 'service_paused');
    if (paused) await audit(q, { ...actor(req), action: paused[1] ? 'service_paused' : 'service_resumed' });
  });
  clearPauseCache();
  res.json(Object.fromEntries(changes));
}));

/* =====================================================================
   Application-issued API keys
   ===================================================================== */
const mapKey = (k) => ({
  id: k.id, name: k.name, display: `${k.prefix}_…${k.last4}`, scopes: k.scopes, createdAt: k.created_at, expiresAt: k.expires_at,
  revokedAt: k.revoked_at, revokedReason: k.revoked_reason, lastUsedAt: k.last_used_at, ratePerMinute: k.rate_per_minute,
  requests7d: k.requests_7d ?? 0, denied7d: k.denied_7d ?? 0,
  state: k.revoked_at ? 'revoked' : k.expires_at && new Date(k.expires_at) <= new Date() ? 'expired' : 'active',
  suspicious: (k.denied_7d ?? 0) >= 20
});

admin.get('/api-keys', wrap(async (req, res) => {
  const { rows } = await asAdmin(req, (q) => q(
    `select k.*, coalesce(sum(d.requests) filter (where d.day > current_date - 7), 0)::int as requests_7d,
            coalesce(sum(d.denied) filter (where d.day > current_date - 7), 0)::int as denied_7d
     from api_keys k left join api_key_daily d on d.key_id = k.id group by k.id order by k.created_at desc`));
  res.json({ scopes: API_SCOPES, items: rows.map(mapKey) });
}));

async function insertKey(q, req, { name, scopes, expiresDays, ratePerMinute, rotatedFrom }) {
  const k = generateApiKey();
  const { rows } = await q(
    `insert into api_keys (name, prefix, key_hash, last4, scopes, created_by, expires_at, rate_per_minute, rotated_from)
     values ($1, $2, $3, $4, $5, $6, case when $7::int is null then null else now() + make_interval(days => $7::int) end, $8, $9) returning *`,
    [name, k.prefix, k.hash, k.last4, scopes, req.user.sub, expiresDays, ratePerMinute, rotatedFrom || null]);
  return { key: k.key, ...mapKey(rows[0]) };
}

admin.post('/api-keys', wrap(async (req, res) => {
  const name = str(req.body?.name, 80);
  const scopes = [...new Set((Array.isArray(req.body?.scopes) ? req.body.scopes : []).map(String))];
  const expiresDays = req.body?.expiresDays === null || req.body?.expiresDays === undefined ? 90 : parseInt(req.body.expiresDays, 10);
  const ratePerMinute = Math.min(6000, Math.max(1, parseInt(req.body?.ratePerMinute, 10) || 120));
  if (!name) return bad(res, 'Give the key a name.');
  if (!scopes.length || scopes.some((s) => !API_SCOPES[s])) return bad(res, 'Choose valid scopes.');
  if (expiresDays !== 0 && (!Number.isInteger(expiresDays) || expiresDays < 1 || expiresDays > 730)) return bad(res, 'Expiry must be 1 to 730 days, or 0 for no expiry.');
  const created = await asAdmin(req, async (q) => {
    const k = await insertKey(q, req, { name, scopes, expiresDays: expiresDays || null, ratePerMinute });
    await audit(q, { ...actor(req), action: 'api_key_created', targetType: 'api_key', targetId: k.id, details: { name, scopes } });
    return k;
  });
  res.status(201).json({ ...created, note: 'Copy this key now. It will not be shown again.' });
}));

admin.post('/api-keys/:id/rotate', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Key not found.' });
  const g = parseInt(req.body?.graceHours, 10);
  const graceHours = Number.isInteger(g) ? Math.min(168, Math.max(0, g)) : 24;
  const out = await asAdmin(req, async (q) => {
    const old = (await q(`select * from api_keys where id = $1 and revoked_at is null and (expires_at is null or expires_at > now()) for update`, [req.params.id])).rows[0];
    if (!old) return null;
    const days = old.expires_at ? Math.max(1, Math.ceil((new Date(old.expires_at) - Date.now()) / 86400000)) : null;
    const k = await insertKey(q, req, { name: old.name, scopes: old.scopes, expiresDays: days, ratePerMinute: old.rate_per_minute, rotatedFrom: old.id });
    await q(`update api_keys set expires_at = least(coalesce(expires_at, 'infinity'), now() + make_interval(hours => $2)) where id = $1`, [old.id, graceHours]);
    await audit(q, { ...actor(req), action: 'api_key_rotated', targetType: 'api_key', targetId: old.id, details: { newKey: k.id, graceHours } });
    return k;
  });
  if (!out) return res.status(404).json({ error: 'Key not found or no longer active.' });
  res.status(201).json({ ...out, oldKeyExpiresInHours: graceHours, note: 'Copy this key now. It will not be shown again.' });
}));

admin.delete('/api-keys/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Key not found.' });
  const ok = await asAdmin(req, async (q) => {
    const { rowCount } = await q("update api_keys set revoked_at = now(), revoked_reason = $2 where id = $1 and revoked_at is null",
      [req.params.id, str(req.body?.reason, 200) || 'revoked by administrator']);
    if (rowCount) await audit(q, { ...actor(req), action: 'api_key_revoked', targetType: 'api_key', targetId: req.params.id });
    return rowCount > 0;
  });
  if (!ok) return res.status(404).json({ error: 'Key not found or already revoked.' });
  res.json({ id: req.params.id, revoked: true });
}));

/** Emergency: revoke every application-issued key at once. */
admin.post('/api-keys/revoke-all', wrap(async (req, res) => {
  if (req.body?.confirm !== 'REVOKE ALL') return bad(res, 'Send {"confirm": "REVOKE ALL"} to confirm.');
  const n = await asAdmin(req, async (q) => {
    const { rowCount } = await q("update api_keys set revoked_at = now(), revoked_reason = 'emergency revoke-all' where revoked_at is null");
    await audit(q, { ...actor(req), action: 'api_keys_emergency_revoke', details: { revoked: rowCount } });
    return rowCount;
  });
  res.json({ revoked: n });
}));

admin.get('/api-keys/:id/usage', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Key not found.' });
  const { rows } = await asAdmin(req, (q) => q(
    `select day, requests, errors, denied from api_key_daily where key_id = $1 and day > current_date - 30 order by day`, [req.params.id]));
  res.json(rows);
}));

/* =====================================================================
   Administrator two-factor sign-in (TOTP)
   ===================================================================== */
admin.get('/mfa', wrap(async (req, res) => {
  const u = (await asAdmin(req, (q) => q('select mfa_enabled_at from users where id = $1', [req.user.sub]))).rows[0];
  res.json({ enabled: Boolean(u?.mfa_enabled_at), required: config.adminRequireMfa, enabledAt: u?.mfa_enabled_at || null });
}));

admin.post('/mfa/setup', limit({ name: 'mfa-setup', windowMs: 10 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  const secret = newSecret();
  const u = await asAdmin(req, async (q) => {
    const r = (await q('select email, mfa_enabled_at from users where id = $1', [req.user.sub])).rows[0];
    if (r.mfa_enabled_at) return { already: true };
    await q('update users set mfa_pending_secret_enc = $2 where id = $1', [req.user.sub, encrypt(secret)]);
    return r;
  });
  if (u.already) return bad(res, 'Two-factor sign-in is already on. Turn it off first to set up a new device.', 409);
  res.json({ secret, otpauthUri: otpauthUri(secret, u.email, config.appName), note: 'Add this to your authenticator app, then confirm with a 6-digit code.' });
}));

admin.post('/mfa/enable', limit({ name: 'mfa-enable', windowMs: 10 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  const out = await asAdmin(req, async (q) => {
    const u = (await q('select mfa_pending_secret_enc from users where id = $1 for update', [req.user.sub])).rows[0];
    if (!u?.mfa_pending_secret_enc) return { error: 'Start the set-up first.' };
    const secret = decrypt(u.mfa_pending_secret_enc);
    const step = verifyCode(secret, String(req.body?.code || '').trim());
    if (step === null) return { error: 'That code is not valid. Check the time on your phone and try the current code.' };
    await q(`update users set mfa_secret_enc = mfa_pending_secret_enc, mfa_pending_secret_enc = null, mfa_enabled_at = now(), mfa_last_step = $2
             where id = $1`, [req.user.sub, step]);
    await audit(q, { ...actor(req), action: 'admin_mfa_enabled' });
    return { ok: true };
  });
  if (out.error) return bad(res, out.error);
  invalidateUser(req.user.sub);
  res.json({ enabled: true });
}));

admin.post('/mfa/disable', limit({ name: 'mfa-disable', windowMs: 10 * 60000, max: 5, by: 'user' }), wrap(async (req, res) => {
  if (config.adminRequireMfa) return bad(res, 'Two-factor sign-in is required on this server (ADMIN_REQUIRE_MFA).', 409);
  const out = await asAdmin(req, async (q) => {
    const u = (await q('select mfa_secret_enc, mfa_last_step from users where id = $1 for update', [req.user.sub])).rows[0];
    if (!u?.mfa_secret_enc) return { error: 'Two-factor sign-in is not on.' };
    if (verifyCode(decrypt(u.mfa_secret_enc), String(req.body?.code || '').trim(), u.mfa_last_step) === null) return { error: 'That code is not valid.' };
    await q('update users set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where id = $1', [req.user.sub]);
    await audit(q, { ...actor(req), action: 'admin_mfa_disabled' });
    return { ok: true };
  });
  if (out.error) return bad(res, out.error);
  invalidateUser(req.user.sub);
  res.json({ enabled: false });
}));

/* =====================================================================
   Demonstration data (SUPER_ADMIN only)
   ===================================================================== */
admin.get('/demo-data', wrap(async (req, res) => {
  const out = await asAdmin(req, async (q) => ({
    ...(await demoStatus(q)),
    lastSeeded: (await q("select value from app_settings where key = 'demo_data_last_seeded'")).rows[0]?.value || null
  }));
  res.json(out);
}));

admin.post('/demo-data', limit({ name: 'demo-seed', windowMs: 10 * 60000, max: 5, by: 'user' }), wrap(async (req, res) => {
  const out = await seedDemoData({ actorId: req.user.sub, actor: 'admin', ip: req.ip });
  res.status(201).json(out);
}));

admin.delete('/demo-data', limit({ name: 'demo-remove', windowMs: 10 * 60000, max: 5, by: 'user' }), wrap(async (req, res) => {
  if (req.body?.confirm !== 'DELETE DEMO DATA') return bad(res, 'Send {"confirm": "DELETE DEMO DATA"} to confirm. Only records flagged as demonstration data are removed.');
  res.json(await removeDemoData({ actorId: req.user.sub, actor: 'admin', ip: req.ip }));
}));

/* =====================================================================
   Management accounts (SUPER_ADMIN only). Roles are fixed by the server
   configuration (ADMIN_EMAIL, OWNER_EMAIL): nobody can promote another
   account to administrator from the app.
   ===================================================================== */
admin.get('/users', wrap(async (req, res) => {
  const { rows } = await asAdmin(req, (q) => q(
    `select id, full_name, email, role, status, mfa_enabled_at, last_login_at, created_at, password_changed_at, must_change_password,
            password_hash like '!%' as invitation_pending
     from users where role in ('admin', 'owner') order by role, created_at`));
  res.json({
    items: rows.map((u) => ({ id: u.id, name: u.full_name, email: u.email, accessRole: roleOf(u), status: u.status, mfaEnabled: Boolean(u.mfa_enabled_at),
      lastLoginAt: u.last_login_at, createdAt: u.created_at, invitationPending: u.invitation_pending, mustChangePassword: u.must_change_password })),
    permissions: {
      SUPER_ADMIN: 'Everything: both tables, reports, users, settings, API keys, security, monitoring, audit logs, demo data.',
      COLLEGE_OWNER: 'Owner dashboard, both tables with contact details, admission updates, final referral report (edit, approve, finalize, export, print). No deletes, API keys, settings, audit logs or infrastructure.',
      STUDENT: 'Own profile, referral link and own referral statistics only.'
    }
  });
}));

/** New single-use invitation for the college owner (replaces earlier links). Also returned so it can be passed on by hand. */
admin.post('/users/:id/invite', limit({ name: 'owner-invite', windowMs: 60 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Account not found.' });
  const out = await asAdmin(req, async (q) => {
    const u = (await q("select id, full_name, email, role from users where id = $1 and role = 'owner'", [req.params.id])).rows[0];
    if (!u) return null;
    const token = await issueEmailToken(q, u.id, 'invite', `admin:${req.user.sub}`);
    const url = resetUrl(token);
    await enqueueEmail(q, 'owner_invite', u.email, { name: u.full_name, url, hours: config.ownerInviteHours });
    await audit(q, { ...actor(req), action: 'owner_invitation_sent', targetType: 'user', targetId: u.id, details: { role: 'SUPER_ADMIN' } });
    return { url };
  });
  if (!out) return res.status(404).json({ error: 'Owner account not found.' });
  res.json({ ...out, expiresInHours: config.ownerInviteHours, note: 'The invitation email is queued. Share this link only with the owner; it works once.' });
}));

/**
 * In-app password reset for the college owner, without email: the super
 * administrator gets a one-time temporary password (shown once, never stored in
 * readable form). The owner must replace it at the next sign-in. All the
 * owner's sessions end. Audit-logged; the password itself is never logged.
 */
admin.post('/users/:id/temp-password', limit({ name: 'owner-temp-pw', windowMs: 60 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Account not found.' });
  const temp = `Rahini-${randomToken(9).replace(/[^A-Za-z0-9]/g, 'x')}`;
  const hash = await hashPassword(temp);
  const ok = await asAdmin(req, async (q) => {
    const u = (await q("select id from users where id = $1 and role = 'owner'", [req.params.id])).rows[0];
    if (!u) return false;
    await q(`update users set password_hash = $2, must_change_password = true, password_changed_at = now(), failed_logins = 0, locked_until = null
             where id = $1`, [u.id, hash]);
    await revokeAllSessions(q, u.id);
    await q("update email_tokens set used_at = now() where user_id = $1 and used_at is null", [u.id]);
    await audit(q, { ...actor(req), action: 'owner_temporary_password_set', targetType: 'user', targetId: u.id, details: { role: 'SUPER_ADMIN' } });
    return true;
  });
  if (!ok) return res.status(404).json({ error: 'Owner account not found.' });
  invalidateUser(req.params.id);
  res.json({ temporaryPassword: temp, note: 'Give this to the owner privately. It works for one sign-in; the app then asks for a new password.' });
}));
