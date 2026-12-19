// Lead Generation Report (FINAL REFERRAL REPORT): every lead a student brought in,
// from both sources:
//   'reg'  - a friend who registered with the student's code (referral_registrations)
//   'form' - details the student sent with "Refer a friend" (referrals), until that
//            friend registers (then the 'reg' row takes over, so nobody is counted twice).
import { decryptSafe, mobileIndex } from './crypto.js';
import { UUID_RE, likeTerm, str } from './http.js';
import { dateWhere, resolveRange } from './dates.js';
import { LEAD_STATUSES, scopeOf } from './staffData.js';

export const LEAD_SORT = { referral: 'x.referral_at', name: 'lower(x.name)', referrer: 'lower(r.full_name)', status: 'x.lead_status' };

export const LEADS_SQL = (where, order, tail) => `
  with x as (
    select 'reg'::text as kind, rr.id, n.full_name as name, n.email as email_plain, null::text as email_enc,
           n.mobile_enc, null::text as mobile_plain, n.mobile_bidx, rr.interested_course_id as course_id,
           rr.counsellor_remarks as remarks, rr.owner_remarks, rr.lead_status, rr.created_at as referral_at,
           rr.referrer_id, rr.is_demo
    from referral_registrations rr join users n on n.id = rr.referee_id
    union all
    select 'form', l.id, l.friend_name, l.friend_email, l.friend_email_enc, l.friend_mobile_enc, l.friend_mobile, l.friend_mobile_bidx,
           l.course_id, l.note, l.owner_remarks, l.lead_status, l.created_at, l.referrer_id, false
    from referrals l where l.registered_user_id is null
  )
  select x.*, c.code as course_code, c.name as course_name, r.full_name as referrer_name, r.student_id as referrer_sid,
         (x.is_demo or r.is_demo) as demo, count(*) over () as total_count
  from x join users r on r.id = x.referrer_id left join courses c on c.id = x.course_id
  where ${where}
  order by ${order}, x.kind, x.id
  ${tail}`;

export function leadsWhere(f, params) {
  const s = scopeOf(f.data);
  const where = [s === 'demo' ? '(x.is_demo or r.is_demo)' : s === 'all' ? 'true' : 'not (x.is_demo or r.is_demo)'];
  const ids = String(f.referrerId || '').split(',').map((v) => v.trim()).filter((v) => UUID_RE.test(v)).slice(0, 200);
  if (ids.length) { params.push(ids); where.push(`x.referrer_id = any($${params.length}::uuid[])`); }
  const st = String(f.leadStatus || '').split(',').filter((v) => LEAD_STATUSES[v]);
  if (st.length) { params.push(st); where.push(`x.lead_status = any($${params.length})`); }
  const q = str(f.q, 100);
  if (q) {
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 10) { params.push(mobileIndex(digits)); where.push(`x.mobile_bidx = $${params.length}`); }
    else { params.push(likeTerm(q.toLowerCase())); where.push(`(lower(x.name) like $${params.length} or lower(coalesce(x.email_plain, '')) like $${params.length})`); }
  }
  if (f.selfId && UUID_RE.test(f.selfId)) { params.push(f.selfId); where.push(`x.referrer_id = $${params.length}`); }
  const r = resolveRange(f.range, f.from, f.to);
  if (r) where.push(dateWhere('x.referral_at', 'ts', r, params));
  return where.join(' and ');
}

export const mapLead = (r, i, offset = 0) => ({
  serial: offset + i + 1,
  id: r.id,
  kind: r.kind,
  key: `${r.kind}:${r.id}`,
  name: r.name,
  email: r.email_plain || decryptSafe(r.email_enc) || '',
  phone: decryptSafe(r.mobile_enc) || r.mobile_plain || '',
  courseId: r.course_id,
  interestedCourse: r.course_code ? `${r.course_code} · ${r.course_name}` : '',
  remarks: r.remarks || '',
  ownerRemarks: r.owner_remarks || '',
  leadStatus: r.lead_status,
  leadStatusLabel: LEAD_STATUSES[r.lead_status] || 'Interested',
  referralAt: r.referral_at,
  referrerId: r.referrer_id,
  referredBy: r.referrer_name,
  referrerStudentId: r.referrer_sid,
  source: r.kind === 'form' ? 'Refer a friend form' : 'Registered with referral code',
  isDemo: r.demo
});

/** What a student may see about their own leads: no internal remarks. */
export const studentLead = (l) => ({
  serial: l.serial, key: l.key, name: l.name, email: l.email, phone: l.phone, interestedCourse: l.interestedCourse,
  status: l.leadStatusLabel, referralAt: l.referralAt, source: l.source
});
