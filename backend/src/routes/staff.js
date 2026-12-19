// College management API: SUPER_ADMIN and COLLEGE_OWNER.
// Every route passes requireAuth + requireStaff, and every query runs in the
// caller's own row-level security context ('admin' or 'owner'). The owner's
// context can read its institution's students and referrals, update admission
// tracking and work on reports; the database refuses anything else (deletes,
// API keys, settings, sessions, audit log reads).
import { Router } from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { asUser, withContext } from '../db.js';
import { audit } from '../audit.js';
import { decrypt } from '../crypto.js';
import { requireAuth, requireStaff, invalidateUser } from '../authz.js';
import { limit, priority } from '../limits.js';
import { UUID_RE, bad, pageParams, str, wrap } from '../http.js';
import { verifyPassword } from '../passwords.js';
import { newSecret, otpauthUri, verifyCode } from '../totp.js';
import { encrypt } from '../crypto.js';
import { isAdminRow, isOwnerRow, roleOf } from '../sessions.js';
import { RANGES, fmtDate, fmtDateTime, istDay, resolveRange } from '../dates.js';
import { toCsv, toPdf, toXlsx } from '../exporters.js';
import { LEADS_SQL, LEAD_SORT, leadsWhere, mapLead } from '../leads.js';
import { WATERMARK, reportCsv, reportHtml, reportPdf, reportView, reportXlsx } from '../reportExport.js';
import {
  ADMISSION_STATUSES, DEFINITIONS, LEAD_STATUSES, EXISTING_SORT, EXISTING_SQL, REFERRED_SORT, REFERRED_SQL, dashboard, existingWhere, mapExisting,
  mapReferred, referredWhere, reportData, scopeOf
} from '../staffData.js';

export const staff = Router();
staff.use(requireAuth, requireStaff, limit({ name: 'staff', windowMs: 60000, max: 600, by: 'user' }));

const heavy = priority('heavy');
const who = (req) => ({ actorId: req.user.sub, actor: req.user.actor, ip: req.ip });
const roleDetail = (req, extra = {}) => ({ role: req.user.role, ...extra });

/** What each role may do. The server enforces this; the app only uses it to hide buttons. */
const PERMISSIONS = {
  SUPER_ADMIN: ['view_dashboard', 'view_tables', 'view_contacts', 'update_admissions', 'reports_edit', 'reports_approve', 'reports_finalize', 'reports_reopen',
    'export', 'manage_students', 'manage_demo_data', 'manage_settings', 'manage_api_keys', 'view_audit', 'view_health', 'manage_users'],
  COLLEGE_OWNER: ['view_dashboard', 'view_tables', 'view_contacts', 'update_admissions', 'reports_edit', 'reports_approve', 'reports_finalize', 'reports_reopen', 'export']
};

staff.get('/permissions', (req, res) => res.json({
  role: req.user.role, permissions: PERMISSIONS[req.user.role] || [], admissionStatuses: ADMISSION_STATUSES, leadStatuses: LEAD_STATUSES, ranges: RANGES, definitions: DEFINITIONS,
  today: istDay(), timezone: 'Asia/Kolkata'
}));

function filtersFrom(src) {
  const keys = ['data', 'q', 'course', 'status', 'year', 'hasReferrals', 'referrerId', 'admission', 'leadStatus', 'followup', 'dateField', 'range', 'from', 'to', 'sort', 'dir', 'id'];
  return Object.fromEntries(keys.filter((k) => src?.[k] !== undefined && src[k] !== '').map((k) => [k, str(src[k], k === 'referrerId' ? 7600 : 300)]));
}
const scopeInfo = (f) => { const s = scopeOf(f.data); return { scope: s, demoIncluded: s !== 'real' }; };

/* =====================================================================
   Table 1: existing students
   ===================================================================== */
staff.get('/existing-students', wrap(async (req, res) => {
  const f = filtersFrom(req.query);
  const p = pageParams(req, EXISTING_SORT, 'registered');
  const params = [];
  const where = existingWhere(f, params);
  params.push(p.pageSize, p.offset);
  const { rows } = await asUser(req, (q) => q(EXISTING_SQL(where, p.orderBy, `limit $${params.length - 1} offset $${params.length}`), params));
  res.json({ ...scopeInfo(f), range: resolveRange(f.range, f.from, f.to), page: p.page, pageSize: p.pageSize, sort: p.sort, dir: p.dir,
    total: Number(rows[0]?.total_count || 0), items: rows.map((r, i) => mapExisting(r, i, p.offset)) });
}));

/** One existing student with every student they referred. */
staff.get('/existing-students/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Student not found.' });
  const out = await asUser(req, async (q) => {
    const params = [];
    const where = existingWhere({ id: req.params.id, data: 'all' }, params);
    const s = (await q(EXISTING_SQL(where, 'u.created_at', 'limit 1'), params)).rows[0];
    if (!s) return null;
    const refs = (await q(REFERRED_SQL('rr.referrer_id = $1', 'rr.created_at desc', ''), [req.params.id])).rows.map((r, i) => mapReferred(r, i));
    return { student: mapExisting(s, 0), referred: refs };
  });
  if (!out) return res.status(404).json({ error: 'Student not found.' });
  res.json(out);
}));

/* =====================================================================
   Table 2: newly referred students
   ===================================================================== */
staff.get('/referred-students', wrap(async (req, res) => {
  const f = filtersFrom(req.query);
  const p = pageParams(req, REFERRED_SORT, 'referral');
  const params = [];
  const where = referredWhere(f, params);
  params.push(p.pageSize, p.offset);
  const { rows } = await asUser(req, (q) => q(REFERRED_SQL(where, p.orderBy, `limit $${params.length - 1} offset $${params.length}`), params));
  res.json({ ...scopeInfo(f), range: resolveRange(f.range, f.from, f.to), page: p.page, pageSize: p.pageSize, sort: p.sort, dir: p.dir,
    total: Number(rows[0]?.total_count || 0), items: rows.map((r, i) => mapReferred(r, i, p.offset)) });
}));

/**
 * Updates the underlying student record: admission status, follow-up date,
 * counselling remarks. Changes show at once in both tables, the dashboard and
 * every report that is not finalized. Each change is audited with before/after.
 */
staff.patch('/referred-students/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Record not found.' });
  const b = req.body || {};
  const set = {};
  if (b.admissionStatus !== undefined) {
    if (!ADMISSION_STATUSES[b.admissionStatus]) return bad(res, 'Choose a valid admission status.');
    set.admission_status = b.admissionStatus;
  }
  if (b.followUpDate !== undefined) {
    if (b.followUpDate !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.followUpDate)) || Number.isNaN(Date.parse(b.followUpDate)))) return bad(res, 'Enter the follow-up date as a calendar date.');
    set.follow_up_date = b.followUpDate;
  }
  if (b.remarks !== undefined) set.counsellor_remarks = str(b.remarks, 1000) || null;
  if (b.ownerRemarks !== undefined) set.owner_remarks = str(b.ownerRemarks, 1000) || null;
  if (b.leadStatus !== undefined) {
    if (!LEAD_STATUSES[b.leadStatus]) return bad(res, 'Choose Interested, Not Interested, Registered or Not Registered.');
    set.lead_status = b.leadStatus;
  }
  if (!Object.keys(set).length) return bad(res, 'Nothing to change.');
  const out = await asUser(req, async (q) => {
    const before = (await q(`select id, admission_status, follow_up_date::text as follow_up_date, counsellor_remarks, owner_remarks, lead_status, is_demo from referral_registrations where id = $1 for update`, [req.params.id])).rows[0];
    if (!before) return null;
    const cols = Object.keys(set);
    const vals = Object.values(set);
    await q(`update referral_registrations set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_by = $${cols.length + 2} where id = $1`,
      [req.params.id, ...vals, req.user.sub]);
    const changes = Object.fromEntries(cols.map((c) => [c, { from: before[c], to: set[c] }]).filter(([, v]) => v.from !== v.to));
    if (changes.admission_status) {
      await audit(q, { ...who(req), action: 'admission_status_changed', targetType: 'referral_registration', targetId: req.params.id,
        details: roleDetail(req, { from: changes.admission_status.from, to: changes.admission_status.to, demo: before.is_demo }) });
    }
    if (changes.lead_status) {
      await audit(q, { ...who(req), action: 'lead_status_changed', targetType: 'referral_registration', targetId: req.params.id,
        details: roleDetail(req, { from: changes.lead_status.from, to: changes.lead_status.to, demo: before.is_demo }) });
    }
    if (Object.keys(changes).some((k) => !['admission_status', 'lead_status'].includes(k))) {
      await audit(q, { ...who(req), action: 'student_record_modified', targetType: 'referral_registration', targetId: req.params.id,
        details: roleDetail(req, { fields: Object.keys(changes).filter((k) => !['admission_status', 'lead_status'].includes(k)), demo: before.is_demo }) });
    }
    const row = (await q(REFERRED_SQL('rr.id = $1', 'rr.id', ''), [req.params.id])).rows[0];
    return mapReferred(row, 0);
  });
  if (!out) return res.status(404).json({ error: 'Record not found.' });
  res.json(out);
}));

/* =====================================================================
   Owner dashboard
   ===================================================================== */
staff.get('/dashboard', wrap(async (req, res) => {
  const f = filtersFrom(req.query);
  const range = resolveRange(f.range, f.from, f.to);
  const scope = scopeOf(f.data);
  const data = await asUser(req, (q) => dashboard(q, { scope, range }));
  const name = (await asUser(req, (q) => q('select full_name from users where id = $1', [req.user.sub]))).rows[0]?.full_name;
  res.json({ ...scopeInfo(f), range, today: istDay(), college: config.collegeName, user: { name, role: req.user.role }, ...data });
}));

/* =====================================================================
   Exports of the tables (one-time links, so a phone browser can download)
   ===================================================================== */
/** Referrers for the Lead Generation Report's name list (everyone who has referred someone). */
staff.get('/referrers', wrap(async (req, res) => {
  const scope = scopeOf(req.query.data);
  const { rows } = await asUser(req, (q) => q(
    `select r.id, r.full_name, r.student_id, r.email, count(*)::int as leads
     from (select referrer_id, is_demo from referral_registrations
           union all select referrer_id, false from referrals where registered_user_id is null) x
     join users r on r.id = x.referrer_id
     where ${scope === 'demo' ? '(x.is_demo or r.is_demo)' : scope === 'all' ? 'true' : 'not (x.is_demo or r.is_demo)'}
     group by r.id order by lower(r.full_name)`));
  res.json({ items: rows.map((r) => ({ id: r.id, name: r.full_name, studentId: r.student_id, email: r.email, leads: r.leads })) });
}));

/** The Lead Generation Report rows (both sources), server-paged. */
staff.get('/leads', wrap(async (req, res) => {
  const f = filtersFrom(req.query);
  const p = pageParams(req, LEAD_SORT, 'referral');
  const params = [];
  const where = leadsWhere(f, params);
  params.push(p.pageSize, p.offset);
  const { rows } = await asUser(req, (q) => q(LEADS_SQL(where, p.orderBy, `limit $${params.length - 1} offset $${params.length}`), params));
  res.json({ ...scopeInfo(f), page: p.page, pageSize: p.pageSize, total: Number(rows[0]?.total_count || 0), items: rows.map((r, i) => mapLead(r, i, p.offset)) });
}));

/** Owner/administrator updates a lead: status, owner remarks, course interested. */
staff.patch('/leads/:kind(reg|form)/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Lead not found.' });
  const b = req.body || {};
  const reg = req.params.kind === 'reg';
  const table = reg ? 'referral_registrations' : 'referrals';
  const cols = { status: 'lead_status', remarks: 'owner_remarks', course: reg ? 'interested_course_id' : 'course_id' };
  const set = {};
  if (b.leadStatus !== undefined) {
    if (!LEAD_STATUSES[b.leadStatus]) return bad(res, 'Choose Interested, Not Interested, Registered or Not Registered.');
    set[cols.status] = b.leadStatus;
  }
  if (b.ownerRemarks !== undefined) set[cols.remarks] = str(b.ownerRemarks, 1000) || null;
  if (b.courseId !== undefined) set[cols.course] = str(b.courseId, 20);
  if (!Object.keys(set).length) return bad(res, 'Nothing to change.');
  const out = await asUser(req, async (q) => {
    if (set[cols.course]) {
      const c = await q('select id from courses where id = $1 and active', [set[cols.course]]);
      if (!c.rows.length) return { status: 400, error: 'Choose a course.' };
    }
    const before = (await q(`select ${Object.values(cols).join(', ')} from ${table} where id = $1 for update`, [req.params.id])).rows[0];
    if (!before) return { status: 404, error: 'Lead not found.' };
    const keys = Object.keys(set);
    await q(`update ${table} set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [req.params.id, ...Object.values(set)]);
    const target = { targetType: reg ? 'referral_registration' : 'referral', targetId: req.params.id };
    if (set[cols.status] && set[cols.status] !== before[cols.status]) {
      await audit(q, { ...who(req), action: 'lead_status_changed', ...target, details: roleDetail(req, { from: before[cols.status], to: set[cols.status] }) });
    }
    if (set[cols.course] && set[cols.course] !== before[cols.course]) {
      await audit(q, { ...who(req), action: 'lead_course_changed', ...target, details: roleDetail(req, { from: before[cols.course], to: set[cols.course] }) });
    }
    if (cols.remarks in set && set[cols.remarks] !== before[cols.remarks]) {
      await audit(q, { ...who(req), action: 'student_record_modified', ...target, details: roleDetail(req, { fields: ['owner_remarks'] }) });
    }
    const params = [req.params.id, req.params.kind];
    const row = (await q(LEADS_SQL('x.id = $1 and x.kind = $2', 'x.referral_at', ''), params)).rows[0];
    return { lead: mapLead(row, 0) };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json(out.lead);
}));

const TABLE_EXPORTS = {
  // FINAL REFERRAL REPORT: Lead Generation Report (Table 3).
  leads: {
    title: 'LEAD GENERATION REPORT', sort: LEAD_SORT, def: 'referral', sql: LEADS_SQL, where: leadsWhere, map: mapLead,
    columns: [['serial', 'SL NO', 6], ['name', 'LEAD NAME', 20], ['email', 'EMAIL ID', 28], ['phone', 'MOBILE NO', 15],
      ['interestedCourse', 'COURSE INTERESTED', 28], ['remarks', 'REMARKS', 30], ['ownerRemarks', 'OWNER REMARKS', 30], ['leadStatusLabel', 'STATUS', 16]]
  },
  existing: {
    title: 'Existing Rahini College students', sort: EXISTING_SORT, def: 'registered', sql: EXISTING_SQL, where: existingWhere, map: mapExisting,
    columns: [['serial', 'S.No', 5], ['studentId', 'Student ID', 13], ['name', 'Student name', 16], ['email', 'Email ID', 24], ['phone', 'Phone', 13],
      ['courseCode', 'Course', 7], ['academicYear', 'Academic year', 13], ['referralCode', 'Referral code', 10], ['registeredAt', 'Registration date', 11, 'date'],
      ['firstReferralAt', 'First referral', 11, 'date'], ['latestReferralAt', 'Latest referral', 11, 'date'], ['totalReferrals', 'Total referrals', 7],
      ['interested', 'Interested', 7], ['confirmed', 'Confirmed', 7], ['conversion', 'Conversion %', 7], ['updatedAt', 'Last updated', 15, 'datetime'],
      ['accountStatus', 'Status', 8]]
  },
  referred: {
    title: 'Newly referred students', sort: REFERRED_SORT, def: 'referral', sql: REFERRED_SQL, where: referredWhere, map: mapReferred,
    columns: [['serial', 'S.No', 5], ['studentId', 'Student ID', 13], ['name', 'Student name', 15], ['email', 'Email ID', 22], ['phone', 'Phone', 12],
      ['interestedCourse', 'Interested course', 10], ['referredBy', 'Referred by', 14], ['referrerStudentId', "Referrer's ID", 12], ['referrerEmail', "Referrer's email", 20],
      ['referrerPhone', "Referrer's phone", 12], ['referralCodeUsed', 'Code used', 9], ['referralAt', 'Referral date', 10, 'date'], ['registeredAt', 'Registration date', 10, 'date'],
      ['followUpDate', 'Follow-up', 10, 'date'], ['admissionStatusLabel', 'Admission status', 12], ['remarks', 'Remarks', 20], ['updatedAt', 'Last updated', 14, 'datetime']]
  }
};

function formatRow(row, columns) {
  const out = { ...row };
  for (const [key, , , kind] of columns) {
    if (kind === 'date') out[key] = fmtDate(row[key]);
    if (kind === 'datetime') out[key] = fmtDateTime(row[key]);
    if (key === 'conversion') out[key] = `${row[key]}%`;
  }
  return out;
}

async function sendTableExport(res, { table, format, filters, user, ip }) {
  const spec = TABLE_EXPORTS[table];
  if (!spec || !['csv', 'xlsx', 'pdf'].includes(format)) return res.status(404).json({ error: 'Not found.' });
  const fakeReq = { query: table === 'leads' ? { sort: 'referral', dir: 'desc', ...(filters || {}) } : (filters || {}) };
  const p = pageParams(fakeReq, spec.sort, spec.def);
  const params = [];
  const where = spec.where(filters || {}, params);
  const rows = await withContext(user.ctx, user.sub, async (q) => {
    const r = await q(spec.sql(where, p.orderBy, 'limit 50000'), params);
    await audit(q, { actorId: user.sub, actor: user.actor, ip, action: 'data_export', targetType: table, details: { role: user.role, format, rows: r.rows.length, filters } });
    return r.rows;
  }, user.institutionId);
  const items = rows.map((r, i) => formatRow(spec.map(r, i, 0), spec.columns));
  const demo = scopeOf(filters?.data) !== 'real' && items.some((r) => r.isDemo);
  const columns = spec.columns.map(([key, label, width]) => ({ key, label, width }));
  const range = resolveRange(filters?.range, filters?.from, filters?.to);
  let title = spec.title;
  if (filters?.referrerId && items[0] && table !== 'leads') title = `Referral report: ${items[0].referredBy} (${items[0].referrerStudentId})`;
  const names = [...new Set(items.map((x) => x.referredBy))];
  const who = !filters?.referrerId ? 'All' : !names.length ? 'Selected students'
    : names.length <= 5 ? names.join(', ') : `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`;
  const headerLines = table === 'leads' ? [`${config.collegeName} - LEAD GENERATION REPORT`, `Referred by: ${who}`,
    `Start date: ${range ? fmtDate(range.from) : 'All'}    End date: ${range ? fmtDate(range.to) : 'All'}`, `Generated: ${fmtDateTime(new Date())} IST    Leads: ${items.length}`] : null;
  const subtitle = `${config.collegeName} · exported ${fmtDateTime(new Date())} IST · ${items.length} rows${range ? ` · ${fmtDate(range.from)} to ${fmtDate(range.to)}` : ''} · confidential`;
  const name = table === 'leads' ? `lead-generation-report-${istDay()}.${format}` : `rahini-${table}-${istDay()}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  const opts = { watermark: demo ? WATERMARK : undefined, subtitle: headerLines ? headerLines.slice(1).join(' · ') : subtitle, headerLines };
  if (format === 'csv') return res.type('text/csv; charset=utf-8').send(toCsv(columns, items, opts));
  if (format === 'xlsx') return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await toXlsx(title, columns, items, opts));
  return res.type('application/pdf').send(await toPdf(title, columns, items, opts));
}

const signLink = (payload) => {
  const token = jwt.sign({ ...payload, jti: crypto.randomUUID() }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '2m' });
  return { url: `${config.apiPublicUrl}/api/files/${token}`, expiresInSeconds: 120 };
};

staff.post('/export-link', limit({ name: 'staff-export-link', windowMs: 10 * 60000, max: 30, by: 'user' }), wrap(async (req, res) => {
  const table = str(req.body?.table, 20);
  const format = str(req.body?.format, 5);
  if (!TABLE_EXPORTS[table] || !['csv', 'xlsx', 'pdf'].includes(format)) return bad(res, 'Unknown export.');
  res.json(signLink({ sub: req.user.sub, purpose: 'staff-export', table, format, filters: filtersFrom(req.body?.filters) }));
}));

/* =====================================================================
   FINAL REFERRAL REPORT
   ===================================================================== */
const REPORT_STATUS = ['draft', 'under_review', 'approved', 'finalized'];
const TEXT_FIELDS = ['observations', 'recommendations', 'notes'];

async function loadReport(q, id) {
  if (!UUID_RE.test(id)) return null;
  return (await q('select * from referral_reports where id = $1', [id])).rows[0] || null;
}
async function namesFor(q, r) {
  const ids = [r.prepared_by, r.reviewed_by, r.approved_by, r.finalized_by, r.created_by, r.updated_by].filter(Boolean);
  const m = new Map((await q('select id, full_name, role, email from users where id = any($1)', [ids])).rows
    .map((u) => [u.id, `${u.full_name} (${roleOf(u) === 'SUPER_ADMIN' ? 'Super Administrator' : roleOf(u) === 'COLLEGE_OWNER' ? 'College Owner' : 'User'})`]));
  return { prepared: m.get(r.prepared_by), reviewed: m.get(r.reviewed_by), approved: m.get(r.approved_by), finalized: m.get(r.finalized_by), created: m.get(r.created_by), updated: m.get(r.updated_by) };
}
const history = (q, req, r, action, changes = {}) => q(
  'insert into referral_report_history (report_id, action, version, changes, actor_id, actor_role) values ($1, $2, $3, $4, $5, $6)',
  [r.id, action, r.version, JSON.stringify(changes), req.user.sub, req.user.role]);
const checkpoint = (q, req, r, label, { snapshot = null, reason = null } = {}) => q(
  `insert into referral_report_versions (report_id, version, status, title, period_from, period_to, data_scope, content, snapshot, reason, label, created_by)
   values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
  [r.id, r.version, r.status, r.title, r.period_from, r.period_to, r.data_scope, JSON.stringify(r.content || {}), snapshot ? JSON.stringify(snapshot) : null, reason, label, req.user.sub]);
const dayStr = (d) => (d instanceof Date ? istDay(d) : String(d).slice(0, 10));

function reportOut(r, names) {
  return {
    id: r.id, reportNo: r.report_no, title: r.title, periodFrom: dayStr(r.period_from), periodTo: dayStr(r.period_to), dataScope: r.data_scope,
    status: r.status, version: r.version, lockVersion: r.lock_version, content: r.content || {},
    preparedBy: names?.prepared || null, preparedAt: r.prepared_at, reviewedBy: names?.reviewed || null, reviewedAt: r.reviewed_at,
    approvedBy: names?.approved || null, approvedAt: r.approved_at, finalizedBy: names?.finalized || null, finalizedAt: r.finalized_at,
    createdBy: names?.created || null, createdAt: r.created_at, updatedBy: names?.updated || null, updatedAt: r.updated_at,
    editable: ['draft', 'under_review'].includes(r.status)
  };
}

/** Live figures, or the frozen snapshot of the latest finalized version. */
async function figuresFor(q, r, versionId = null) {
  if (versionId) {
    const v = (await q('select * from referral_report_versions where id = $1 and report_id = $2', [versionId, r.id])).rows[0];
    if (!v) return null;
    return { data: v.snapshot || await reportData(q, { scope: v.data_scope, from: dayStr(v.period_from), to: dayStr(v.period_to) }), version: v, frozen: Boolean(v.snapshot) };
  }
  if (r.status === 'finalized') {
    const v = (await q('select * from referral_report_versions where report_id = $1 and snapshot is not null order by id desc limit 1', [r.id])).rows[0];
    if (v) return { data: v.snapshot, version: v, frozen: true };
  }
  return { data: await reportData(q, { scope: r.data_scope, from: dayStr(r.period_from), to: dayStr(r.period_to) }), version: null, frozen: false };
}

staff.get('/reports', wrap(async (req, res) => {
  const rows = await asUser(req, async (q) => {
    const list = (await q('select * from referral_reports order by updated_at desc limit 200')).rows;
    return Promise.all(list.map(async (r) => reportOut(r, await namesFor(q, r))));
  });
  res.json({ items: rows });
}));

function periodFrom(body) {
  const r = body?.range && body.range !== 'custom' ? resolveRange(body.range) : resolveRange('custom', body?.periodFrom, body?.periodTo);
  return r;
}

staff.post('/reports', limit({ name: 'report-create', windowMs: 60 * 60000, max: 30, by: 'user' }), wrap(async (req, res) => {
  const period = periodFrom(req.body);
  if (!period) return bad(res, 'Choose the reporting period.');
  const scope = scopeOf(req.body?.dataScope);
  const title = str(req.body?.title, 160) || `Referral report ${fmtDate(period.from)} to ${fmtDate(period.to)}`;
  const out = await asUser(req, async (q) => {
    const r = (await q(
      `insert into referral_reports (report_no, title, period_from, period_to, data_scope, created_by, updated_by, prepared_by, prepared_at, institution_id)
       values ('RPT-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || lpad(nextval('report_number_seq')::text, 4, '0'),
               $1, $2, $3, $4, $5, $5, $5, now(), coalesce($6, '00000000-0000-0000-0000-000000000001'::uuid)) returning *`,
      [title, period.from, period.to, scope, req.user.sub, req.user.institutionId])).rows[0];
    await history(q, req, r, 'created', { title, period, scope });
    await audit(q, { ...who(req), action: 'report_created', targetType: 'report', targetId: r.id, details: roleDetail(req, { reportNo: r.report_no }) });
    return reportOut(r, await namesFor(q, r));
  });
  res.status(201).json(out);
}));

staff.get('/reports/:id', heavy, wrap(async (req, res) => {
  const out = await asUser(req, async (q) => {
    const r = await loadReport(q, req.params.id);
    if (!r) return null;
    const fig = await figuresFor(q, r);
    return { report: reportOut(r, await namesFor(q, r)), data: fig.data, frozen: fig.frozen, frozenVersionId: fig.version?.id || null };
  });
  if (!out) return res.status(404).json({ error: 'Report not found.' });
  res.json(out);
}));

function mergeContent(current, patch, changes) {
  const next = { ...current };
  for (const k of TEXT_FIELDS) {
    if (patch[k] === undefined) continue;
    const v = str(patch[k], 5000);
    if ((current[k] || '') !== v) changes[k] = { from: (current[k] || '').slice(0, 500), to: v.slice(0, 500) };
    next[k] = v;
  }
  for (const k of ['studentRemarks', 'referralRemarks']) {
    if (!patch[k] || typeof patch[k] !== 'object') continue;
    const map = { ...(current[k] || {}) };
    for (const [id, val] of Object.entries(patch[k]).slice(0, 500)) {
      if (!UUID_RE.test(id)) continue;
      const v = val === null ? '' : str(val, 1000);
      if ((map[id] || '') === v) continue;
      changes[`${k}.${id}`] = { from: (map[id] || '').slice(0, 300), to: v.slice(0, 300) };
      if (v) map[id] = v; else delete map[id];
    }
    if (Object.keys(map).length > 5000) throw Object.assign(new Error('too many remarks'), { status: 400 });
    next[k] = map;
  }
  return next;
}

/** Saves report-only edits (notes, recommendations, owner remarks, title, period). */
staff.patch('/reports/:id', limit({ name: 'report-save', windowMs: 60000, max: 120, by: 'user' }), wrap(async (req, res) => {
  const b = req.body || {};
  const mode = b.mode === 'save' ? 'save' : 'autosave';
  const out = await asUser(req, async (q) => {
    const r = (await q('select * from referral_reports where id = $1 for update', [UUID_RE.test(req.params.id) ? req.params.id : null])).rows[0];
    if (!r) return { status: 404, error: 'Report not found.' };
    if (!['draft', 'under_review'].includes(r.status)) return { status: 409, error: `This report is ${r.status.replace('_', ' ')}. Reopen it to make changes.` };
    if (Number.isInteger(b.lockVersion) && b.lockVersion !== r.lock_version) {
      return { status: 409, error: 'Someone else saved this report a moment ago. Your view has been refreshed; re-apply your change.', code: 'stale' };
    }
    const changes = {};
    const content = mergeContent(r.content || {}, b.content || {}, changes);
    let { title } = r;
    let pf = dayStr(r.period_from);
    let pt = dayStr(r.period_to);
    let scope = r.data_scope;
    if (b.title !== undefined && str(b.title, 160) && str(b.title, 160) !== title) { changes.title = { from: title, to: str(b.title, 160) }; title = str(b.title, 160); }
    if (b.periodFrom !== undefined || b.periodTo !== undefined || b.range) {
      const p = periodFrom({ range: b.range, periodFrom: b.periodFrom ?? pf, periodTo: b.periodTo ?? pt });
      if (p && (p.from !== pf || p.to !== pt)) { changes.period = { from: `${pf}..${pt}`, to: `${p.from}..${p.to}` }; pf = p.from; pt = p.to; }
    }
    if (b.dataScope !== undefined && scopeOf(b.dataScope) !== scope) { changes.dataScope = { from: scope, to: scopeOf(b.dataScope) }; scope = scopeOf(b.dataScope); }
    if (!Object.keys(changes).length && mode === 'autosave') return { report: r, unchanged: true };
    const n = (await q(`update referral_reports set content = $2, title = $3, period_from = $4, period_to = $5, data_scope = $6,
                         lock_version = lock_version + 1, updated_by = $7, updated_at = now() where id = $1 returning *`,
      [r.id, JSON.stringify(content), title, pf, pt, scope, req.user.sub])).rows[0];
    if (Object.keys(changes).length) {
      await history(q, req, n, mode === 'save' ? 'saved' : 'autosaved', changes);
      await audit(q, { ...who(req), action: 'report_modified', targetType: 'report', targetId: r.id, details: roleDetail(req, { reportNo: r.report_no, mode, fields: Object.keys(changes).slice(0, 50) }) });
    }
    if (mode === 'save') await checkpoint(q, req, n, 'Saved draft');
    return { report: n };
  });
  if (out.error) return res.status(out.status).json({ error: out.error, code: out.code });
  const names = await asUser(req, (q) => namesFor(q, out.report));
  res.json({ report: reportOut(out.report, names), unchanged: Boolean(out.unchanged) });
}));

const TRANSITIONS = {
  submit: { from: ['draft'], to: 'under_review', label: 'Submitted for review', audit: 'report_submitted' },
  approve: { from: ['under_review'], to: 'approved', label: 'Approved', audit: 'report_approved' },
  finalize: { from: ['approved'], to: 'finalized', label: 'Finalized', audit: 'report_finalized' },
  reopen: { from: ['under_review', 'approved', 'finalized'], to: 'draft', label: 'Reopened', audit: 'report_reopened' }
};

staff.post('/reports/:id/:action(submit|approve|finalize|reopen)', heavy, limit({ name: 'report-flow', windowMs: 60000, max: 30, by: 'user' }), wrap(async (req, res) => {
  const t = TRANSITIONS[req.params.action];
  const reason = str(req.body?.reason, 500);
  if (req.params.action === 'reopen') {
    if (reason.length < 5) return bad(res, 'Give a reason for reopening (at least 5 characters).');
  }
  // Reopening a finalized report needs the signed-in person's password again.
  let reauthOk = true;
  if (req.params.action === 'reopen') {
    const cur = await asUser(req, (q) => q('select status from referral_reports where id = $1', [UUID_RE.test(req.params.id) ? req.params.id : null]));
    if (cur.rows[0]?.status === 'finalized') {
      const u = (await withContext('auth', null, (q) => q('select password_hash from users where id = $1', [req.user.sub]))).rows[0];
      reauthOk = (await verifyPassword(u?.password_hash, String(req.body?.password ?? ''))).ok;
    }
  }
  if (!reauthOk) return bad(res, 'Enter your password to reopen a finalized report.', 403);
  const out = await asUser(req, async (q) => {
    const r = (await q('select * from referral_reports where id = $1 for update', [UUID_RE.test(req.params.id) ? req.params.id : null])).rows[0];
    if (!r) return { status: 404, error: 'Report not found.' };
    if (!t.from.includes(r.status)) return { status: 409, error: `A ${r.status.replace('_', ' ')} report cannot be ${t.label.toLowerCase()}.` };
    let n;
    if (req.params.action === 'submit') {
      n = (await q(`update referral_reports set status = 'under_review', prepared_by = $2, prepared_at = now(), lock_version = lock_version + 1, updated_by = $2, updated_at = now()
                    where id = $1 returning *`, [r.id, req.user.sub])).rows[0];
      await checkpoint(q, req, n, t.label);
    } else if (req.params.action === 'approve') {
      n = (await q(`update referral_reports set status = 'approved', reviewed_by = $2, reviewed_at = now(), approved_by = $2, approved_at = now(),
                    lock_version = lock_version + 1, updated_by = $2, updated_at = now() where id = $1 returning *`, [r.id, req.user.sub])).rows[0];
      await checkpoint(q, req, n, t.label);
    } else if (req.params.action === 'finalize') {
      n = (await q(`update referral_reports set status = 'finalized', finalized_by = $2, finalized_at = now(), lock_version = lock_version + 1, updated_by = $2, updated_at = now()
                    where id = $1 returning *`, [r.id, req.user.sub])).rows[0];
      // The frozen copy: later changes to student records never alter a finalized version.
      const snapshot = await reportData(q, { scope: n.data_scope, from: dayStr(n.period_from), to: dayStr(n.period_to) });
      await checkpoint(q, req, n, t.label, { snapshot });
    } else {
      n = (await q(`update referral_reports set status = 'draft', version = version + 1, reviewed_by = null, reviewed_at = null, approved_by = null, approved_at = null,
                    finalized_by = null, finalized_at = null, lock_version = lock_version + 1, updated_by = $2, updated_at = now() where id = $1 returning *`, [r.id, req.user.sub])).rows[0];
      await checkpoint(q, req, n, t.label, { reason });
    }
    await history(q, req, n, req.params.action, { status: { from: r.status, to: n.status }, ...(reason ? { reason } : {}) });
    await audit(q, { ...who(req), action: t.audit, targetType: 'report', targetId: r.id, details: roleDetail(req, { reportNo: r.report_no, version: n.version, ...(reason ? { reason } : {}) }) });
    return { report: n };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  const names = await asUser(req, (q) => namesFor(q, out.report));
  res.json({ report: reportOut(out.report, names) });
}));

staff.get('/reports/:id/versions', wrap(async (req, res) => {
  const out = await asUser(req, async (q) => {
    const r = await loadReport(q, req.params.id);
    if (!r) return null;
    return (await q(`select v.id, v.version, v.status, v.label, v.reason, v.title, v.period_from::text as period_from, v.period_to::text as period_to,
                            v.data_scope, v.snapshot is not null as frozen, v.created_at, u.full_name as created_by
                     from referral_report_versions v left join users u on u.id = v.created_by where v.report_id = $1 order by v.id desc`, [r.id])).rows;
  });
  if (!out) return res.status(404).json({ error: 'Report not found.' });
  res.json({ items: out });
}));

staff.get('/reports/:id/versions/:vid', heavy, wrap(async (req, res) => {
  const vid = parseInt(req.params.vid, 10);
  const out = await asUser(req, async (q) => {
    const r = await loadReport(q, req.params.id);
    if (!r) return null;
    const fig = await figuresFor(q, r, vid);
    if (!fig) return null;
    const v = fig.version;
    return { version: { id: v.id, version: v.version, status: v.status, label: v.label, reason: v.reason, title: v.title, content: v.content, createdAt: v.created_at,
      periodFrom: dayStr(v.period_from), periodTo: dayStr(v.period_to), dataScope: v.data_scope }, data: fig.data, frozen: fig.frozen };
  });
  if (!out) return res.status(404).json({ error: 'Version not found.' });
  res.json(out);
}));

/** Copies an earlier version's report-only content (notes, remarks, title, period) into the working copy. */
staff.post('/reports/:id/versions/:vid/restore', wrap(async (req, res) => {
  const vid = parseInt(req.params.vid, 10);
  const out = await asUser(req, async (q) => {
    const r = (await q('select * from referral_reports where id = $1 for update', [UUID_RE.test(req.params.id) ? req.params.id : null])).rows[0];
    if (!r) return { status: 404, error: 'Report not found.' };
    if (!['draft', 'under_review'].includes(r.status)) return { status: 409, error: 'Reopen the report before restoring an earlier version.' };
    const v = (await q('select * from referral_report_versions where id = $1 and report_id = $2', [vid, r.id])).rows[0];
    if (!v) return { status: 404, error: 'Version not found.' };
    const n = (await q(`update referral_reports set content = $2, title = $3, period_from = $4, period_to = $5, data_scope = $6,
                         lock_version = lock_version + 1, updated_by = $7, updated_at = now() where id = $1 returning *`,
      [r.id, JSON.stringify(v.content), v.title, v.period_from, v.period_to, v.data_scope, req.user.sub])).rows[0];
    await checkpoint(q, req, n, 'Restored', { reason: `Restored from version ${v.version} (${v.label}, ${fmtDateTime(v.created_at)} IST)` });
    await history(q, req, n, 'restored', { fromVersionId: v.id, fromVersion: v.version, label: v.label });
    await audit(q, { ...who(req), action: 'report_modified', targetType: 'report', targetId: r.id, details: roleDetail(req, { reportNo: r.report_no, restoredFrom: v.id }) });
    return { report: n };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  const names = await asUser(req, (q) => namesFor(q, out.report));
  res.json({ report: reportOut(out.report, names) });
}));

staff.get('/reports/:id/history', wrap(async (req, res) => {
  const out = await asUser(req, async (q) => {
    const r = await loadReport(q, req.params.id);
    if (!r) return null;
    return (await q(`select h.id, h.action, h.version, h.changes, h.actor_role, h.created_at, u.full_name as actor
                     from referral_report_history h left join users u on u.id = h.actor_id where h.report_id = $1 order by h.id desc limit 500`, [r.id])).rows;
  });
  if (!out) return res.status(404).json({ error: 'Report not found.' });
  res.json({ items: out });
}));

staff.post('/reports/:id/export-link', limit({ name: 'report-export-link', windowMs: 10 * 60000, max: 30, by: 'user' }), wrap(async (req, res) => {
  const format = str(req.body?.format, 6);
  if (!['pdf', 'xlsx', 'csv', 'print'].includes(format)) return bad(res, 'Choose PDF, Excel, CSV or print.');
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Report not found.' });
  const versionId = req.body?.versionId ? parseInt(req.body.versionId, 10) : null;
  res.json(signLink({ sub: req.user.sub, purpose: 'report-export', reportId: req.params.id, format, versionId }));
}));

/* =====================================================================
   Two-factor sign-in for staff (required for the administrator, optional
   for the owner unless OWNER_REQUIRE_MFA=true)
   ===================================================================== */
const asSelf = (req, fn) => withContext('auth', null, fn);
staff.get('/mfa', wrap(async (req, res) => {
  const u = (await asSelf(req, (q) => q('select mfa_enabled_at from users where id = $1', [req.user.sub]))).rows[0];
  res.json({ enabled: Boolean(u?.mfa_enabled_at), required: req.user.isAdmin ? config.adminRequireMfa : config.ownerRequireMfa, enabledAt: u?.mfa_enabled_at || null });
}));
staff.post('/mfa/setup', limit({ name: 'staff-mfa-setup', windowMs: 10 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  const secret = newSecret();
  const u = await asSelf(req, async (q) => {
    const r = (await q('select email, mfa_enabled_at from users where id = $1', [req.user.sub])).rows[0];
    if (r.mfa_enabled_at) return { already: true };
    await q('update users set mfa_pending_secret_enc = $2 where id = $1', [req.user.sub, encrypt(secret)]);
    return r;
  });
  if (u.already) return bad(res, 'Two-factor sign-in is already on.', 409);
  res.json({ secret, otpauthUri: otpauthUri(secret, u.email, config.appName) });
}));
staff.post('/mfa/enable', limit({ name: 'staff-mfa-enable', windowMs: 10 * 60000, max: 10, by: 'user' }), wrap(async (req, res) => {
  const out = await asSelf(req, async (q) => {
    const u = (await q('select mfa_pending_secret_enc from users where id = $1 for update', [req.user.sub])).rows[0];
    if (!u?.mfa_pending_secret_enc) return { error: 'Start the set-up first.' };
    const step = verifyCode(decrypt(u.mfa_pending_secret_enc), String(req.body?.code || '').trim());
    if (step === null) return { error: 'That code is not valid. Check the time on your phone and try the current code.' };
    await q(`update users set mfa_secret_enc = mfa_pending_secret_enc, mfa_pending_secret_enc = null, mfa_enabled_at = now(), mfa_last_step = $2 where id = $1`, [req.user.sub, step]);
    await audit(q, { ...who(req), action: `${req.user.actor}_mfa_enabled`, details: roleDetail(req) });
    return { ok: true };
  });
  if (out.error) return bad(res, out.error);
  invalidateUser(req.user.sub);
  res.json({ enabled: true });
}));
staff.post('/mfa/disable', limit({ name: 'staff-mfa-disable', windowMs: 10 * 60000, max: 5, by: 'user' }), wrap(async (req, res) => {
  if (req.user.isAdmin ? config.adminRequireMfa : config.ownerRequireMfa) return bad(res, 'Two-factor sign-in is required for this account.', 409);
  const out = await asSelf(req, async (q) => {
    const u = (await q('select mfa_secret_enc, mfa_last_step from users where id = $1 for update', [req.user.sub])).rows[0];
    if (!u?.mfa_secret_enc) return { error: 'Two-factor sign-in is not on.' };
    if (verifyCode(decrypt(u.mfa_secret_enc), String(req.body?.code || '').trim(), u.mfa_last_step) === null) return { error: 'That code is not valid.' };
    await q('update users set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where id = $1', [req.user.sub]);
    await audit(q, { ...who(req), action: `${req.user.actor}_mfa_disabled`, details: roleDetail(req) });
    return { ok: true };
  });
  if (out.error) return bad(res, out.error);
  invalidateUser(req.user.sub);
  res.json({ enabled: false });
}));

/* =====================================================================
   One-time download links (opened in the phone's browser)
   ===================================================================== */
const usedTokens = new Map();
export const files = Router();
files.get('/:token', heavy, limit({ name: 'files', windowMs: 60000, max: 30 }), wrap(async (req, res) => {
  let p;
  try { p = jwt.verify(req.params.token, config.jwtSecret, { algorithms: ['HS256'] }); } catch { return res.status(410).type('text').send('This download link has expired. Create a new one in the app.'); }
  if (!['staff-export', 'report-export'].includes(p.purpose) || usedTokens.has(p.jti)) return res.status(410).type('text').send('This download link has already been used.');
  const u = (await withContext('system', null, (q) => q('select id, role, email, status, is_demo, mfa_enabled_at, institution_id, must_change_password from users where id = $1', [p.sub]))).rows[0];
  const isAdmin = isAdminRow(u);
  const isOwner = isOwnerRow(u);
  const mfaMissing = (isAdmin && config.adminRequireMfa && !u.mfa_enabled_at) || (isOwner && config.ownerRequireMfa && !u.mfa_enabled_at);
  if (!u || !(isAdmin || isOwner) || u.status !== 'active' || u.is_demo || mfaMissing || u.must_change_password) return res.status(403).type('text').send('College management access only.');
  usedTokens.set(p.jti, Date.now());
  for (const [k, t] of usedTokens) if (Date.now() - t > 300000) usedTokens.delete(k);
  const user = { sub: u.id, ctx: isAdmin ? 'admin' : 'owner', actor: isAdmin ? 'admin' : 'owner', role: roleOf(u), institutionId: u.institution_id };
  if (p.purpose === 'staff-export') return sendTableExport(res, { table: p.table, format: p.format, filters: p.filters, user, ip: req.ip });

  const out = await withContext(user.ctx, user.sub, async (q) => {
    const r = await loadReport(q, p.reportId);
    if (!r) return null;
    const fig = await figuresFor(q, r, p.versionId || null);
    if (!fig) return null;
    const names = await namesFor(q, r);
    const meta = fig.version ? { ...r, title: fig.version.title, content: fig.version.content, status: fig.version.status, version: fig.version.version } : r;
    await audit(q, { actorId: user.sub, actor: user.actor, ip: req.ip, action: 'report_download', targetType: 'report', targetId: r.id,
      details: { role: user.role, format: p.format, reportNo: r.report_no, version: meta.version, versionId: fig.version?.id || null, frozen: fig.frozen } });
    return reportView({ report: meta, data: fig.data, names });
  }, user.institutionId);
  if (!out) return res.status(404).type('text').send('Report not found.');
  const base = `${out.reportNo}-v${out.version}-${out.status.toLowerCase().replace(/\s+/g, '-')}`;
  res.setHeader('Cache-Control', 'no-store');
  if (p.format === 'print') {
    const nonce = crypto.randomBytes(16).toString('base64');
    res.setHeader('Content-Security-Policy', `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    return res.type('html').send(reportHtml(out, nonce));
  }
  res.setHeader('Content-Disposition', `attachment; filename="${base}.${p.format}"`);
  if (p.format === 'csv') return res.type('text/csv; charset=utf-8').send(reportCsv(out));
  if (p.format === 'xlsx') return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await reportXlsx(out));
  return res.type('application/pdf').send(await reportPdf(out));
}));

