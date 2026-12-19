// Queries shared by the owner/admin tables, dashboard, exports and the final
// referral report. Every figure is computed from the database rows; nothing is
// typed in by hand. Callers run these inside the caller's RLS context.
import { decryptSafe, mobileIndex } from './crypto.js';
import { UUID_RE, likeTerm, str } from './http.js';
import { dateWhere, fmtDate, fmtDateTime, istDay, resolveRange, addDays } from './dates.js';
import { referralLink } from './users.js';

export const ADMISSION_STATUSES = {
  interested: 'Interested',
  contacted: 'Contacted',
  follow_up_required: 'Follow-up Required',
  counselling_scheduled: 'Counselling Scheduled',
  counselling_completed: 'Counselling Completed',
  application_submitted: 'Application Submitted',
  admission_confirmed: 'Admission Confirmed',
  not_interested: 'Not Interested',
  rejected: 'Rejected'
};
const CLOSED = "('admission_confirmed', 'not_interested', 'rejected')";
const COUNSELLED = "('counselling_completed', 'application_submitted', 'admission_confirmed')";
const APPLIED = "('application_submitted', 'admission_confirmed')";

/** Lead status, set by the owner or administrator in the Final referral report. */
export const LEAD_STATUSES = { interested: 'Interested', not_interested: 'Not Interested', registered: 'Registered', not_registered: 'Not Registered' };

/** Definitions shown next to the figures, so everyone reads them the same way. */
export const DEFINITIONS = {
  interested: 'Referred students whose status is still Interested (not yet contacted).',
  contacted: 'Referred students the college has acted on (any status after Interested).',
  pendingAdmissions: 'Not yet confirmed, rejected or marked not interested.',
  pendingFollowUps: 'Follow-up date today or later, admission still pending.',
  overdueFollowUps: 'Follow-up date has passed, admission still pending.',
  counsellingCompleted: 'Reached Counselling Completed or a later stage.',
  applicationsSubmitted: 'Reached Application Submitted or Admission Confirmed.',
  conversion: 'Admission Confirmed ÷ referred students.'
};

/** 'real' (default), 'demo' or 'all'. Demo records stay out of figures unless asked for. */
export const scopeOf = (v) => (['demo', 'all'].includes(v) ? v : 'real');
export const scopeSql = (alias, scope) => (scope === 'demo' ? `${alias}.is_demo` : scope === 'all' ? 'true' : `not ${alias}.is_demo`);

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/* ------------------------------------------------------------------ */
/* Table 1: existing students                                          */
/* ------------------------------------------------------------------ */
// Everyone who joined through a referral is tracked in Table 2 (with their
// admission status); Table 1 lists the college's existing students.
const NOT_PROSPECT = `not exists (select 1 from referral_registrations p where p.referee_id = u.id)`;

export const EXISTING_SORT = {
  registered: 'u.created_at', name: 'lower(u.full_name)', studentId: 'u.student_id', course: 'c.code', year: 'u.academic_year',
  total: 'coalesce(a.total, 0)', interested: 'coalesce(a.interested, 0)', confirmed: 'coalesce(a.confirmed, 0)',
  conversion: 'coalesce(a.confirmed::numeric / nullif(a.total, 0), 0)', first: 'a.first_ref', latest: 'a.latest_ref', updated: 'u.updated_at', status: 'u.status'
};
const EXISTING_DATES = { registration: ['u.created_at', 'ts'], first: ['a.first_ref', 'ts'], latest: ['a.latest_ref', 'ts'], updated: ['u.updated_at', 'ts'] };

function searchClause(q, params, textCols, bidxCols) {
  const s = str(q, 100);
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 10 && digits.length === s.replace(/[\s+\-()]/g, '').length) {
    params.push(mobileIndex(digits));
    return `(${bidxCols.map((c) => `${c} = $${params.length}`).join(' or ')})`;
  }
  params.push(likeTerm(s.toLowerCase()));
  return `(${textCols.map((c) => `lower(coalesce(${c}, '')) like $${params.length}`).join(' or ')})`;
}

export function existingWhere(f, params) {
  const where = ["u.role = 'student'", scopeSql('u', scopeOf(f.data)), NOT_PROSPECT];
  const s = searchClause(f.q, params, ['u.full_name', 'u.email', 'u.student_id', 'u.referral_code'], ['u.mobile_bidx']);
  if (s) where.push(s);
  if (f.course) { params.push(str(f.course, 20)); where.push(`u.course_id = $${params.length}`); }
  if (['active', 'suspended'].includes(f.status)) { params.push(f.status); where.push(`u.status = $${params.length}`); }
  if (f.year) { params.push(likeTerm(str(f.year, 20).toLowerCase())); where.push(`lower(coalesce(u.academic_year, '')) like $${params.length}`); }
  if (f.hasReferrals === 'yes') where.push('coalesce(a.total, 0) > 0');
  if (f.id && UUID_RE.test(f.id)) { params.push(f.id); where.push(`u.id = $${params.length}`); }
  const r = resolveRange(f.range, f.from, f.to);
  const d = EXISTING_DATES[f.dateField] || EXISTING_DATES.registration;
  if (r) where.push(dateWhere(d[0], d[1], r, params));
  return where.join(' and ');
}

export const EXISTING_SQL = (where, order, tail) => `
  with a as (
    select referrer_id, count(*)::int as total,
           count(*) filter (where admission_status = 'interested')::int as interested,
           count(*) filter (where admission_status <> 'interested')::int as contacted,
           count(*) filter (where admission_status = 'admission_confirmed')::int as confirmed,
           count(*) filter (where admission_status not in ${CLOSED})::int as pending,
           count(*) filter (where admission_status in ('rejected', 'not_interested'))::int as rejected,
           min(created_at) as first_ref, max(created_at) as latest_ref
    from referral_registrations group by referrer_id)
  select u.id, u.student_id, u.full_name, u.email, u.mobile_enc, u.referral_code, u.academic_year, u.created_at, u.updated_at,
         u.status, u.is_demo, u.course_id, c.code as course_code, c.name as course_name,
         coalesce(a.total, 0) as total, coalesce(a.interested, 0) as interested, coalesce(a.contacted, 0) as contacted,
         coalesce(a.confirmed, 0) as confirmed, coalesce(a.pending, 0) as pending, coalesce(a.rejected, 0) as rejected,
         a.first_ref, a.latest_ref, count(*) over () as total_count
  from users u
  left join a on a.referrer_id = u.id
  left join courses c on c.id = u.course_id
  where ${where}
  order by ${order}, u.id
  ${tail}`;

export const mapExisting = (r, i, offset = 0) => ({
  serial: offset + i + 1,
  id: r.id,
  studentId: r.student_id,
  name: r.full_name,
  email: r.email,
  phone: decryptSafe(r.mobile_enc),
  course: r.course_code ? `${r.course_code} · ${r.course_name}` : '',
  courseCode: r.course_code,
  academicYear: r.academic_year || '',
  referralCode: r.referral_code,
  referralLink: referralLink(r.referral_code),
  registeredAt: r.created_at,
  firstReferralAt: r.first_ref,
  latestReferralAt: r.latest_ref,
  totalReferrals: r.total,
  interested: r.interested,
  contacted: r.contacted,
  confirmed: r.confirmed,
  pending: r.pending,
  rejected: r.rejected,
  conversion: pct(r.confirmed, r.total),
  updatedAt: r.updated_at,
  accountStatus: r.status,
  isDemo: r.is_demo
});

/* ------------------------------------------------------------------ */
/* Table 2: newly referred students                                    */
/* ------------------------------------------------------------------ */
export const REFERRED_SORT = {
  referral: 'rr.created_at', registration: 'n.created_at', enquiry: 'rr.enquiry_at', followup: 'rr.follow_up_date', updated: 'rr.updated_at',
  confirmed: 'rr.admission_confirmed_at', name: 'lower(n.full_name)', referrer: 'lower(r.full_name)', status: 'rr.admission_status',
  studentId: 'n.student_id', course: 'ic.code'
};
const REFERRED_DATES = {
  referral: ['rr.created_at', 'ts'], registration: ['n.created_at', 'ts'], enquiry: ['rr.enquiry_at', 'ts'],
  followup: ['rr.follow_up_date', 'date'], confirmed: ['rr.admission_confirmed_at', 'ts'], updated: ['rr.updated_at', 'ts']
};

export function referredWhere(f, params) {
  const where = [scopeSql('rr', scopeOf(f.data))];
  const s = searchClause(f.q, params,
    ['n.full_name', 'n.email', 'n.student_id', 'rr.code_used', 'r.full_name', 'r.student_id', 'r.email'], ['n.mobile_bidx', 'r.mobile_bidx']);
  if (s) where.push(s);
  // One referrer, or several separated by commas (Names list with checkboxes).
  const refIds = String(f.referrerId || '').split(',').map((x) => x.trim()).filter((x) => UUID_RE.test(x)).slice(0, 200);
  if (refIds.length) { params.push(refIds); where.push(`rr.referrer_id = any($${params.length}::uuid[])`); }
  if (f.course) { params.push(str(f.course, 20)); where.push(`rr.interested_course_id = $${params.length}`); }
  const leads = String(f.leadStatus || '').split(',').filter((x) => LEAD_STATUSES[x]);
  if (leads.length) { params.push(leads); where.push(`rr.lead_status = any($${params.length})`); }
  const statuses = String(f.admission || '').split(',').filter((x) => ADMISSION_STATUSES[x]);
  if (statuses.length) { params.push(statuses); where.push(`rr.admission_status = any($${params.length})`); }
  const today = istDay();
  if (f.followup === 'overdue') { params.push(today); where.push(`rr.follow_up_date < $${params.length}::date and rr.admission_status not in ${CLOSED}`); }
  if (f.followup === 'today') { params.push(today); where.push(`rr.follow_up_date = $${params.length}::date and rr.admission_status not in ${CLOSED}`); }
  if (f.followup === 'upcoming') { params.push(today, addDays(today, 7)); where.push(`rr.follow_up_date between $${params.length - 1}::date and $${params.length}::date and rr.admission_status not in ${CLOSED}`); }
  if (f.id && UUID_RE.test(f.id)) { params.push(f.id); where.push(`rr.id = $${params.length}`); }
  const r = resolveRange(f.range, f.from, f.to);
  const d = REFERRED_DATES[f.dateField] || REFERRED_DATES.referral;
  if (r) where.push(dateWhere(d[0], d[1], r, params));
  return where.join(' and ');
}

export const REFERRED_SQL = (where, order, tail) => `
  select rr.id, rr.code_used, rr.created_at, rr.enquiry_at, rr.follow_up_date::text as follow_up_date, rr.admission_status,
         rr.admission_confirmed_at, rr.counsellor_remarks, rr.updated_at, rr.lead_status, rr.owner_remarks, rr.preferred_department, rr.is_demo, rr.status as referral_status,
         ic.code as course_code, ic.name as course_name, rr.interested_course_id,
         n.id as new_id, n.student_id as new_student_id, n.full_name as new_name, n.email as new_email, n.mobile_enc as new_mobile, n.created_at as new_created,
         r.id as ref_id, r.student_id as ref_student_id, r.full_name as ref_name, r.email as ref_email, r.mobile_enc as ref_mobile,
         count(*) over () as total_count
  from referral_registrations rr
  join users n on n.id = rr.referee_id
  join users r on r.id = rr.referrer_id
  left join courses ic on ic.id = rr.interested_course_id
  where ${where}
  order by ${order}, rr.id
  ${tail}`;

export function mapReferred(r, i, offset = 0) {
  const today = istDay();
  const open = !['admission_confirmed', 'not_interested', 'rejected'].includes(r.admission_status);
  return {
    serial: offset + i + 1,
    id: r.id,
    studentId: r.new_student_id,
    studentUserId: r.new_id,
    name: r.new_name,
    email: r.new_email,
    phone: decryptSafe(r.new_mobile),
    interestedCourse: r.course_code ? `${r.course_code} · ${r.course_name}` : '',
    courseId: r.interested_course_id,
    department: r.preferred_department || '',
    referrerId: r.ref_id,
    referredBy: r.ref_name,
    referrerStudentId: r.ref_student_id,
    referrerEmail: r.ref_email,
    referrerPhone: decryptSafe(r.ref_mobile),
    referralCodeUsed: r.code_used || '',
    referralAt: r.created_at,
    registeredAt: r.new_created,
    enquiryAt: r.enquiry_at,
    followUpDate: r.follow_up_date,
    followUpState: !r.follow_up_date || !open ? 'none' : r.follow_up_date < today ? 'overdue' : r.follow_up_date === today ? 'today' : 'upcoming',
    admissionStatus: r.admission_status,
    admissionStatusLabel: ADMISSION_STATUSES[r.admission_status],
    admissionConfirmedAt: r.admission_confirmed_at,
    remarks: r.counsellor_remarks || '',
    ownerRemarks: r.owner_remarks || '',
    leadStatus: r.lead_status,
    leadStatusLabel: LEAD_STATUSES[r.lead_status] || 'Interested',
    updatedAt: r.updated_at,
    isDemo: r.is_demo
  };
}

/* ------------------------------------------------------------------ */
/* Summary figures for a period (dashboard cards, report summary)      */
/* ------------------------------------------------------------------ */
export async function summary(q, { scope, range }) {
  const params = [];
  const conds = [scopeSql('rr', scope)];
  if (range) conds.push(dateWhere('rr.created_at', 'ts', range, params));
  params.push(istDay());
  const t = `$${params.length}::date`;
  const s = (await q(`select count(*)::int as referred,
      count(*) filter (where admission_status = 'interested')::int as interested,
      count(*) filter (where admission_status <> 'interested')::int as contacted,
      count(*) filter (where admission_status not in ${CLOSED})::int as pending,
      count(*) filter (where follow_up_date >= ${t} and admission_status not in ${CLOSED})::int as pending_followups,
      count(*) filter (where follow_up_date < ${t} and admission_status not in ${CLOSED})::int as overdue_followups,
      count(*) filter (where admission_status in ${COUNSELLED})::int as counselling_completed,
      count(*) filter (where admission_status in ${APPLIED})::int as applications,
      count(*) filter (where admission_status = 'admission_confirmed')::int as confirmed,
      count(*) filter (where admission_status = 'rejected')::int as rejected,
      count(*) filter (where admission_status = 'not_interested')::int as not_interested
    from referral_registrations rr where ${conds.join(' and ')}`, params)).rows[0];
  const ex = (await q(`select count(*)::int as n from users u where u.role = 'student' and ${scopeSql('u', scope)} and ${NOT_PROSPECT}`)).rows[0].n;
  return {
    totalExistingStudents: ex,
    totalReferredStudents: s.referred,
    interested: s.interested,
    contacted: s.contacted,
    pendingAdmissions: s.pending,
    pendingFollowUps: s.pending_followups,
    overdueFollowUps: s.overdue_followups,
    counsellingCompleted: s.counselling_completed,
    applicationsSubmitted: s.applications,
    confirmedAdmissions: s.confirmed,
    rejectedAdmissions: s.rejected,
    notInterested: s.not_interested,
    conversionRate: pct(s.confirmed, s.referred)
  };
}

/** Everything the owner dashboard shows, in one round trip. */
export async function dashboard(q, { scope, range }) {
  const sc = scopeSql('rr', scope);
  const today = istDay();
  const cards = await summary(q, { scope, range });
  const quick = async (r) => {
    const p = [];
    const w = dateWhere('rr.created_at', 'ts', r, p);
    return (await q(`select count(*)::int as n from referral_registrations rr where ${sc} and ${w}`, p)).rows[0].n;
  };
  const rangeP = [];
  const rangeW = range ? dateWhere('rr.created_at', 'ts', range, rangeP) : 'true';

  const days = range ? Math.min(92, Math.max(1, Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400000) + 1)) : 30;
  const dailyFrom = range && days <= 92 ? range.from : addDays(today, -29);
  const daily = (await q(`select to_char(d, 'YYYY-MM-DD') as day, coalesce(x.n, 0)::int as referrals, coalesce(x.c, 0)::int as confirmed
      from generate_series($1::date, $1::date + ($2::int - 1), interval '1 day') d
      left join (select (rr.created_at at time zone 'Asia/Kolkata')::date as day, count(*) as n,
                        count(*) filter (where rr.admission_status = 'admission_confirmed') as c
                 from referral_registrations rr where ${sc} group by 1) x on x.day = d::date
      order by d`, [dailyFrom, range ? days : 30])).rows;
  const monthly = (await q(`select to_char(g.mo, 'YYYY-MM') as month, coalesce(x.n, 0)::int as referrals, coalesce(x.c, 0)::int as confirmed
      from generate_series(date_trunc('month', $1::date) - interval '11 months', date_trunc('month', $1::date), interval '1 month') g(mo)
      left join (select date_trunc('month', rr.created_at at time zone 'Asia/Kolkata') as mo, count(*) as n,
                        count(*) filter (where rr.admission_status = 'admission_confirmed') as c
                 from referral_registrations rr where ${sc} group by 1) x on x.mo = g.mo
      order by g.mo`, [today])).rows;
  const byCourse = (await q(`select coalesce(c.code, 'Not set') as course, coalesce(c.name, '') as name, count(*)::int as referrals,
        count(*) filter (where rr.admission_status = 'admission_confirmed')::int as confirmed
      from referral_registrations rr left join courses c on c.id = rr.interested_course_id
      where ${sc} and ${rangeW} group by 1, 2 order by 3 desc`, rangeP)).rows;
  const byStatus = (await q(`select admission_status as status, count(*)::int as n from referral_registrations rr
      where ${sc} and ${rangeW} group by 1`, rangeP)).rows;
  const byDept = (await q(`select coalesce(nullif(rr.preferred_department, ''), 'Not set') as department, count(*)::int as referrals,
        count(*) filter (where rr.admission_status = 'admission_confirmed')::int as confirmed,
        count(*) filter (where rr.admission_status not in ${CLOSED})::int as pending
      from referral_registrations rr where ${sc} and ${rangeW} group by 1 order by 2 desc`, rangeP)).rows;
  const top = (await q(`select r.id, r.student_id, r.full_name, count(*)::int as total,
        count(*) filter (where rr.admission_status = 'admission_confirmed')::int as confirmed
      from referral_registrations rr join users r on r.id = rr.referrer_id
      where ${sc} and ${rangeW} group by r.id order by confirmed desc, total desc, r.full_name limit 10`, rangeP)).rows;
  const fu = async (cond, order) => (await q(REFERRED_SQL(`${sc} and rr.admission_status not in ${CLOSED} and ${cond}`, order, 'limit 10'), [today])).rows.map((r, i) => mapReferred(r, i));
  const overdue = await fu('rr.follow_up_date < $1::date', 'rr.follow_up_date asc');
  const upcoming = await fu("rr.follow_up_date between $1::date and $1::date + 7", 'rr.follow_up_date asc');

  const statusCounts = Object.fromEntries(Object.keys(ADMISSION_STATUSES).map((k) => [k, byStatus.find((s) => s.status === k)?.n || 0]));
  return {
    cards: {
      ...cards,
      todayReferrals: await quick(resolveRange('today')),
      weekReferrals: await quick(resolveRange('this_week')),
      monthReferrals: await quick(resolveRange('this_month'))
    },
    definitions: DEFINITIONS,
    charts: {
      daily,
      monthly,
      byCourse,
      statusDistribution: Object.entries(ADMISSION_STATUSES).map(([k, label]) => ({ status: k, label, count: statusCounts[k] })),
      funnel: [
        { stage: 'Referred', count: cards.totalReferredStudents },
        { stage: 'Contacted', count: cards.contacted },
        { stage: 'Counselling completed', count: cards.counsellingCompleted },
        { stage: 'Application submitted', count: cards.applicationsSubmitted },
        { stage: 'Admission confirmed', count: cards.confirmedAdmissions }
      ],
      topReferrers: top.map((t) => ({ id: t.id, studentId: t.student_id, name: t.full_name, total: t.total, confirmed: t.confirmed, conversion: pct(t.confirmed, t.total) })),
      byDepartment: byDept.map((d) => ({ ...d, conversion: pct(d.confirmed, d.referrals) }))
    },
    followUps: { overdue, upcoming }
  };
}

/* ------------------------------------------------------------------ */
/* Final referral report data                                          */
/* ------------------------------------------------------------------ */
export async function reportData(q, { scope, from, to }) {
  const range = { from, to };
  const sum = await summary(q, { scope, range });
  const p = [];
  const w = dateWhere('rr.created_at', 'ts', range, p);
  const sw = (await q(`select r.id, r.student_id, r.full_name, r.email, r.mobile_enc, count(*)::int as total,
        count(*) filter (where rr.admission_status = 'interested')::int as interested,
        count(*) filter (where rr.admission_status <> 'interested')::int as contacted,
        count(*) filter (where rr.admission_status = 'admission_confirmed')::int as confirmed,
        count(*) filter (where rr.admission_status not in ${CLOSED})::int as pending,
        count(*) filter (where rr.admission_status in ('rejected', 'not_interested'))::int as rejected
      from referral_registrations rr join users r on r.id = rr.referrer_id
      where ${scopeSql('rr', scope)} and ${w}
      group by r.id order by r.student_id`, p)).rows;
  const p2 = [];
  const detailed = (await q(REFERRED_SQL(`${scopeSql('rr', scope)} and ${dateWhere('rr.created_at', 'ts', range, p2)}`, 'r.student_id, rr.created_at', ''), p2)).rows
    .map((r, i) => mapReferred(r, i));
  const p3 = [];
  const demoRows = (await q(`select count(*)::int as n from referral_registrations rr where rr.is_demo and ${dateWhere('rr.created_at', 'ts', range, p3)}`, p3)).rows[0].n;
  return {
    period: { from, to },
    scope,
    containsDemo: scope !== 'real' && demoRows > 0,
    computedAt: new Date().toISOString(),
    summary: sum,
    studentWise: sw.map((r, i) => ({
      serial: i + 1, id: r.id, studentId: r.student_id, name: r.full_name, email: r.email, phone: decryptSafe(r.mobile_enc),
      total: r.total, interested: r.interested, contacted: r.contacted, confirmed: r.confirmed, pending: r.pending, rejected: r.rejected,
      conversion: pct(r.confirmed, r.total)
    })),
    detailed
  };
}

/** Formats a value for exports: dates as DD/MM/YYYY (and hh:mm AM/PM IST). */
export const fmt = { date: fmtDate, dateTime: fmtDateTime };
