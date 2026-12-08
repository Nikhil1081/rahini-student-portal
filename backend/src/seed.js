import bcrypt from 'bcryptjs';
import { query } from './db.js';

// Demo accounts for testing only. Turn off with SEED_DEMO=false once real accounts exist.
const DEMO_PASSWORD = 'Demo@1234';
const DEMO_USERS = [
  { email: 'student.demo@rahini.test', name: 'Demo Student', role: 'student', course: 'dmlt' },
  { email: 'admissions.demo@rahini.test', name: 'Demo Admissions', role: 'admissions', course: null },
  { email: 'admin.demo@rahini.test', name: 'Demo Admin', role: 'admin', course: null }
];

export async function seedDemo() {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 12);
  for (const u of DEMO_USERS) {
    await query(
      `insert into users (student_id, role, full_name, email, mobile, course_id, password_hash)
       values (case when $2 = 'student' then 'RPMC-DEMO-0001' else null end, $2, $3, $1, '9999999999', $4, $5)
       on conflict (email) do nothing`,
      [u.email, u.role, u.name, u.course, hash]
    );
  }
  await query(
    `insert into notices (title, body, audience)
     select 'Welcome to the student portal', 'Your login and referral tools are ready. Check here for updates from the college.', 'all'
     where not exists (select 1 from notices)`
  );
  console.log('Demo accounts ready (password for all: %s):', DEMO_PASSWORD);
  DEMO_USERS.forEach((u) => console.log('  %s  (%s)', u.email, u.role));
}
