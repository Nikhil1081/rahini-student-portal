// Demonstration data: 30 fictional existing students, each referring exactly 10
// fictional prospective students (300), linked through real foreign keys.
//
// Safety:
// - every row is flagged is_demo = true and uses reserved example domains
//   (@demo.example.com / @demo.example.org) and non-dialable numbers (+91 0000x xxxxx);
// - demo accounts cannot sign in (no usable password; login and sessions refuse is_demo);
// - no email is ever queued for them (jobs.enqueueEmail refuses demo addresses);
// - their referral codes are refused by registration and the public referral page;
// - running the generator again creates nothing new (fixed IDs, ON CONFLICT DO NOTHING);
// - removal deletes only rows that are BOTH is_demo AND on the reserved demo domains.
import { system } from './db.js';
import { encrypt, mobileIndex } from './crypto.js';
import { audit } from './audit.js';
import { addDays, istDay } from './dates.js';

export const DEMO_EXISTING = 30;
export const DEMO_PER_REFERRER = 10;
export const DEMO_REFERRED = DEMO_EXISTING * DEMO_PER_REFERRER;
const LOCK = 727101;

/* Deterministic random numbers, so every run produces the same people. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Regional name groups, so first and family names go together naturally.
const GROUPS = [
  { w: 4, m: ['Sai', 'Teja', 'Harsha', 'Venkatesh', 'Srinivas', 'Pranav', 'Karthik', 'Ravi', 'Bharath', 'Charan', 'Mahesh', 'Rakesh'],
    f: ['Lakshmi', 'Swathi', 'Keerthi', 'Harini', 'Sindhu', 'Ramya', 'Bhavana', 'Divya', 'Sravani', 'Mounika', 'Tejaswini', 'Pravallika'],
    s: ['Reddy', 'Rao', 'Naidu', 'Chowdary', 'Varma', 'Murthy', 'Prasad', 'Kondapalli', 'Gaddam', 'Pothula'] },
  { w: 3, m: ['Arun', 'Karthikeyan', 'Vignesh', 'Suresh', 'Prakash', 'Dinesh', 'Senthil', 'Gokul', 'Hari', 'Ashok'],
    f: ['Meera', 'Revathi', 'Gayathri', 'Priya', 'Nandhini', 'Kavitha', 'Abirami', 'Janani', 'Sowmya', 'Deepa'],
    s: ['Iyer', 'Krishnan', 'Subramanian', 'Raman', 'Natarajan', 'Sundaram', 'Murugan', 'Venkatesan', 'Rajendran', 'Selvam'] },
  { w: 3, m: ['Manjunath', 'Raghavendra', 'Chetan', 'Kiran', 'Nagaraj', 'Pradeep', 'Santosh', 'Vinay'],
    f: ['Sahana', 'Chaitra', 'Akshata', 'Spoorthi', 'Pallavi', 'Shwetha', 'Ranjitha', 'Bhoomika'],
    s: ['Gowda', 'Hegde', 'Shetty', 'Bhat', 'Kamath', 'Pai', 'Shenoy', 'Kulkarni'] },
  { w: 2, m: ['Abhijith', 'Anoop', 'Jithin', 'Vishnu', 'Sreejith', 'Arjun'],
    f: ['Anjali', 'Aswathy', 'Athira', 'Gopika', 'Lekshmi', 'Nimisha'],
    s: ['Nair', 'Menon', 'Pillai', 'Kurup', 'Panicker', 'Warrier'] },
  { w: 4, m: ['Aarav', 'Vivaan', 'Aditya', 'Rohan', 'Abhishek', 'Yash', 'Dhruv', 'Ishaan', 'Kunal', 'Ankit', 'Saurabh', 'Vikas'],
    f: ['Ananya', 'Diya', 'Riya', 'Isha', 'Neha', 'Tanvi', 'Shruti', 'Kritika', 'Sakshi', 'Pooja', 'Anushka', 'Muskan'],
    s: ['Sharma', 'Verma', 'Gupta', 'Mishra', 'Pandey', 'Tiwari', 'Yadav', 'Chauhan', 'Saxena', 'Agarwal', 'Srivastava', 'Tripathi'] },
  { w: 2, m: ['Omkar', 'Sanket', 'Tejas', 'Harsh', 'Parth', 'Jay'],
    f: ['Sayali', 'Rutuja', 'Mrunal', 'Hetal', 'Khushi', 'Janhvi'],
    s: ['Patil', 'Deshpande', 'Joshi', 'Patel', 'Shah', 'Desai', 'Pawar', 'Jadhav'] },
  { w: 2, m: ['Arnab', 'Sourav', 'Debashish', 'Ritwik', 'Anirban', 'Soumya'],
    f: ['Ishita', 'Moumita', 'Sreya', 'Payel', 'Tanushree', 'Rimpa'],
    s: ['Banerjee', 'Chatterjee', 'Mukherjee', 'Das', 'Bose', 'Ghosh', 'Sen', 'Mohanty'] },
  { w: 2, m: ['Imran', 'Faisal', 'Arif', 'Sameer', 'Irfan', 'Zaid', 'Aamir'],
    f: ['Ayesha', 'Fatima', 'Sana', 'Zoya', 'Nazia', 'Rukhsar'],
    s: ['Khan', 'Ahmed', 'Siddiqui', 'Qureshi', 'Shaikh', 'Ansari', 'Syed'] },
  { w: 2, m: ['Joseph', 'Kevin', 'Ashwin', 'Jerin', 'Alan', 'Sebastian'],
    f: ['Mary', 'Sharon', 'Jincy', 'Ancy', 'Merlin', 'Stella'],
    s: ['DSouza', 'Fernandes', 'Mathew', 'George', 'Varghese', 'Rodrigues', 'Thomas'] },
  { w: 1, m: ['Gurpreet', 'Jaspreet', 'Manpreet', 'Amandeep', 'Harjot'],
    f: ['Simran', 'Jasleen', 'Navneet', 'Harleen', 'Gurleen'],
    s: ['Singh', 'Gill', 'Sandhu', 'Dhillon', 'Grewal'] }
];
const COURSES = [
  ['dmlt', 'Medical Laboratory Technology'],
  ['otat', 'Operation Theatre & Anaesthesia Technology'],
  ['dmit', 'Medical Imaging Technology'],
  ['ddt', 'Dialysis Technology']
];
const REMARKS = [
  'Enquired about fees and hostel facilities.',
  'Wants to visit the campus with parents this week.',
  'Asked about course duration and hospital internship.',
  'Prefers a call after 5 PM.',
  'Comparing with another college; send the brochure.',
  'Asked about scholarships and fee instalments.',
  'Prefers WhatsApp for updates.',
  'Will decide after Class 12 results.',
  'Interested in the laboratory practical sessions.',
  'Asked about placement support after the diploma.'
];

const pick = (r, a) => a[Math.floor(r() * a.length)];
const slug = (s) => s.toLowerCase().replace(/[^a-z]/g, '');

function people(r, n, taken) {
  const total = GROUPS.reduce((a, g) => a + g.w, 0);
  const out = [];
  while (out.length < n) {
    let x = r() * total;
    const g = GROUPS.find((gr) => (x -= gr.w) < 0) || GROUPS[0];
    const female = r() < 0.55; // paramedical courses have more women
    let first = pick(r, female ? g.f : g.m);
    let last = pick(r, g.s);
    if (g.s.includes('Singh')) last = female ? 'Kaur' : pick(r, g.s);
    if (first === last) continue;
    const name = `${first} ${last}`;
    if (taken.has(name)) continue;
    taken.add(name);
    out.push({ first, last, name });
  }
  return out;
}

/** Version of the generator. When it changes, the server replaces old demo records once (see server.js). */
export const DEMO_VERSION = 2;

const DAY = 86400000;
// A time of day in IST (hours 9.5 to 18.5), moved off Sundays: offices are closed.
function officeTime(r, dayStr) {
  let d = new Date(`${dayStr}T00:00:00Z`);
  if (d.getUTCDay() === 0) d = new Date(d.getTime() + DAY); // Sunday → Monday
  const mins = 570 + Math.floor(r() * 540); // 09:30 to 18:30
  return new Date(d.getTime() + mins * 60000 - 330 * 60000); // IST → UTC
}

/**
 * The full demonstration data set, relative to `now`, on a logical timeline:
 * - existing students joined in the July–September admission season of the
 *   last two intakes (18 in the earlier intake, 12 in the latest);
 * - each one's 10 referrals are spread evenly from about three weeks after
 *   they joined up to today, so referrals fall in many different months
 *   (and a few today and yesterday), on working days, in office hours;
 * - enquiry comes before the referral, the friend's registration follows
 *   within two days, and the next follow-up is due 3–10 days after the last
 *   contact (older leads have a re-contact date around now).
 */
export function buildDemoSet(now = new Date()) {
  const r = rng(20261219);
  const taken = new Set();
  const today = istDay(now);
  const nowMs = now.getTime();
  const existingPeople = people(r, DEMO_EXISTING, taken);
  const referredPeople = people(r, DEMO_REFERRED, taken);
  const [ty, tm] = today.split('-').map(Number);
  const latestIntake = tm >= 10 ? ty : ty - 1; // the intake season has finished
  const ayStart = (d) => { const [y, m] = istDay(d).split('-').map(Number); return m >= 6 ? y : y - 1; };
  const currentAy = ayStart(now);

  const existing = existingPeople.map((p, i) => {
    const n = String(i + 1).padStart(3, '0');
    const intake = i < 18 ? latestIntake - 1 : latestIntake;
    const dayInSeason = Math.floor(r() * 92); // 1 July + 0..91 days
    const created = officeTime(r, istDay(new Date(Date.UTC(intake, 6, 1) + dayInSeason * DAY)));
    const year = Math.max(1, Math.min(3, currentAy - ayStart(created) + 1));
    const [courseId] = COURSES[i % COURSES.length];
    return {
      studentId: `RPMC-DEMO-E${n}`,
      fullName: p.name,
      email: `${slug(p.first)}.${slug(p.last)}.e${n}@demo.example.com`,
      mobile: `+91000010${String(i + 1).padStart(4, '0')}`,
      courseId,
      academicYear: `${currentAy}-${String((currentAy + 1) % 100).padStart(2, '0')} · Year ${year}`,
      referralCode: `DEMO${n}`,
      createdAt: created,
      updatedAt: new Date(Math.min(nowMs - DAY, created.getTime() + (5 + Math.floor(r() * 40)) * DAY))
    };
  });

  const referred = referredPeople.map((p, j) => {
    const i = Math.floor(j / DEMO_PER_REFERRER);
    const k = j % DEMO_PER_REFERRER;
    const ref = existing[i];
    const n = String(j + 1).padStart(3, '0');
    // Ten equal slices between "settled in" and today; one referral in each slice.
    const startMs = ref.createdAt.getTime() + 21 * DAY;
    const slice = (nowMs - startMs) / DEMO_PER_REFERRER;
    let day = istDay(new Date(startMs + slice * (k + 0.15 + r() * 0.7)));
    if (k === 9 && i % 3 === 0) day = today; // some referrals today
    else if (k === 9 && i % 3 === 1) day = addDays(today, -1); // and yesterday
    let referralAt = officeTime(r, day);
    if (referralAt.getTime() > nowMs - 60000) referralAt = new Date(nowMs - (30 + Math.floor(r() * 90)) * 60000);
    const enquiryAt = new Date(Math.max(ref.createdAt.getTime() + DAY, referralAt.getTime() - Math.floor(r() * 4) * DAY - Math.floor(r() * 3) * 3600000));
    const registeredAt = new Date(Math.min(nowMs - 30000, referralAt.getTime() + Math.floor(r() * 48 * 60) * 60000));
    // Next follow-up: 3–10 days after the referral; for older leads, a re-contact date around now.
    let follow = addDays(istDay(referralAt), 3 + Math.floor(r() * 8));
    if (follow < addDays(today, -14)) follow = addDays(today, Math.floor(r() * 29) - 7);
    const [courseId, dept] = r() < 0.5 ? COURSES.find((c) => c[0] === ref.courseId) : pick(r, COURSES); // friends often pick the same course
    return {
      studentId: `RPMC-DEMO-R${n}`,
      fullName: p.name,
      email: `${slug(p.first)}.${slug(p.last)}.r${n}@demo.example.org`,
      mobile: `+91000020${String(j + 1).padStart(4, '0')}`,
      courseId,
      department: dept,
      referralCode: `DEMOR${n}`,
      referrerStudentId: ref.studentId,
      codeUsed: ref.referralCode,
      referralAt,
      enquiryAt,
      registeredAt,
      followUp: follow,
      remarks: pick(r, REMARKS)
    };
  });
  return { existing, referred };
}

/** Creates any missing demonstration records. Never touches real records. */
export async function seedDemoData({ actorId = null, actor = 'system', ip = null, now = new Date() } = {}) {
  const set = buildDemoSet(now);
  return system(async (q) => {
    await q('select pg_advisory_xact_lock($1)', [LOCK]);
    let created = 0;
    const ids = new Map();
    for (const s of set.existing) {
      const ins = await q(
        `insert into users (student_id, role, full_name, email, mobile_enc, mobile_bidx, course_id, academic_year, referral_code,
                            password_hash, status, email_verified_at, created_at, updated_at, is_demo)
         values ($1, 'student', $2, $3, $4, $5, $6, $7, $8, '!demo-no-login', 'active', $9, $9, $10, true)
         on conflict do nothing returning id`,
        [s.studentId, s.fullName, s.email, encrypt(s.mobile), mobileIndex(s.mobile), s.courseId, s.academicYear, s.referralCode, s.createdAt, s.updatedAt]);
      created += ins.rowCount;
    }
    const ex = await q("select id, student_id from users where is_demo and student_id like 'RPMC-DEMO-E%'");
    for (const row of ex.rows) ids.set(row.student_id, row.id);

    for (const s of set.referred) {
      const referrerId = ids.get(s.referrerStudentId);
      if (!referrerId) continue;
      const ins = await q(
        `insert into users (student_id, role, full_name, email, mobile_enc, mobile_bidx, course_id, referral_code, referred_by,
                            password_hash, status, created_at, updated_at, is_demo)
         values ($1, 'student', $2, $3, $4, $5, $6, $7, $8, '!demo-no-login', 'active', $9, $9, true)
         on conflict do nothing returning id`,
        [s.studentId, s.fullName, s.email, encrypt(s.mobile), mobileIndex(s.mobile), s.courseId, s.referralCode, referrerId, s.registeredAt]);
      created += ins.rowCount;
      const refereeId = ins.rows[0]?.id || (await q('select id from users where student_id = $1 and is_demo', [s.studentId])).rows[0]?.id;
      if (!refereeId) continue;
      await q(
        `insert into referral_registrations (referee_id, referrer_id, code_used, source, status, admission_status, interested_course_id,
           preferred_department, enquiry_at, follow_up_date, counsellor_remarks, created_at, updated_at, is_demo)
         values ($1, $2, $3, 'code', 'pending', 'interested', $4, $5, $6, $7, $8, $9, $9, true)
         on conflict (referee_id) do nothing`,
        [refereeId, referrerId, s.codeUsed, s.courseId, s.department, s.enquiryAt, s.followUp, s.remarks, s.referralAt]);
    }
    const status = await demoStatus(q);
    await q(`insert into app_settings (key, value) values ('demo_data_last_seeded', $1)
             on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(new Date().toISOString())]);
    await q(`insert into app_settings (key, value) values ('demo_data_version', $1)
             on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(DEMO_VERSION)]);
    await audit(q, { actorId, actor, ip, action: 'demo_data_generated', details: { created, ...status.counts } });
    return { created, ...status.counts, checks: status.checks };
  });
}

/** Counts and integrity checks over the demonstration records. */
export async function demoStatus(q) {
  const c = (await q(`select
      count(*) filter (where u.is_demo and u.student_id like 'RPMC-DEMO-E%')::int as existing,
      count(*) filter (where u.is_demo and u.student_id like 'RPMC-DEMO-R%')::int as referred_users,
      count(*) filter (where u.is_demo)::int as total_users,
      count(*) filter (where not u.is_demo)::int as real_users
    from users u`)).rows[0];
  const rr = (await q(`select count(*)::int as n,
      count(*) filter (where n.created_at < r.created_at)::int as dated_before_referrer,
      count(*) filter (where rr.created_at < r.created_at)::int as referral_before_referrer,
      count(*) filter (where not n.is_demo or not r.is_demo)::int as mixed
    from referral_registrations rr join users n on n.id = rr.referee_id join users r on r.id = rr.referrer_id
    where rr.is_demo`)).rows[0];
  const per = (await q(`select coalesce(min(k), 0)::int as min, coalesce(max(k), 0)::int as max from (
      select count(rr.id) as k from users u left join referral_registrations rr on rr.referrer_id = u.id and rr.is_demo
      where u.is_demo and u.student_id like 'RPMC-DEMO-E%' group by u.id) t`)).rows[0];
  const dup = (await q(`select
      (select count(*) from (select lower(full_name) from users where is_demo group by 1 having count(*) > 1) d)::int as names,
      (select count(*) from (select mobile_bidx from users where is_demo group by 1 having count(*) > 1) d)::int as phones,
      (select count(*) from (select referral_code from users where is_demo and referral_code is not null group by 1 having count(*) > 1) d)::int as codes`)).rows[0];
  return {
    counts: { existing: c.existing, referred: rr.n, demoUsers: c.total_users, realUsers: c.real_users, minPerReferrer: per.min, maxPerReferrer: per.max },
    checks: {
      exactly30Existing: c.existing === DEMO_EXISTING,
      exactly300Referred: rr.n === DEMO_REFERRED && c.referred_users === DEMO_REFERRED,
      exactly10Each: per.min === DEMO_PER_REFERRER && per.max === DEMO_PER_REFERRER,
      total330: c.total_users === DEMO_EXISTING + DEMO_REFERRED,
      noDuplicates: dup.names === 0 && dup.phones === 0 && dup.codes === 0,
      referralsAfterReferrerRegistered: rr.referral_before_referrer === 0 && rr.dated_before_referrer === 0,
      demoLinkedOnlyToDemo: rr.mixed === 0
    }
  };
}

/** Deletes demonstration records only (is_demo AND a reserved demo domain). */
export async function removeDemoData({ actorId, actor = 'admin', ip = null }) {
  return system(async (q) => {
    await q('select pg_advisory_xact_lock($1)', [LOCK]);
    const rr = await q('delete from referral_registrations where is_demo');
    const u = await q(`delete from users where is_demo and (email like '%@demo.example.com' or email like '%@demo.example.org')`);
    await audit(q, { actorId, actor, ip, action: 'demo_data_removed', details: { users: u.rowCount, referrals: rr.rowCount } });
    return { removedUsers: u.rowCount, removedReferrals: rr.rowCount };
  });
}
