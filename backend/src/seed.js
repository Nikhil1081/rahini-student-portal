import bcrypt from 'bcryptjs';
import { withContext } from './db.js';

// One demo student account for testing. Turn off with SEED_DEMO=false once real accounts exist.
// There are no demo staff or admin accounts: the only administrator is created from ADMIN_PASSWORD.
const DEMO_PASSWORD = 'Demo@1234';
const DEMO_STUDENT = { email: 'student.demo@rahini.test', name: 'Demo Student', course: 'dmlt' };

export async function seedDemo() {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 12);
  await withContext('system', null, async (q) => {
    await q(
      `insert into users (student_id, role, full_name, email, mobile, course_id, password_hash)
       values ('RPMC-DEMO-0001', 'student', $1, $2, '9999999999', $3, $4)
       on conflict (email) do nothing`,
      [DEMO_STUDENT.name, DEMO_STUDENT.email, DEMO_STUDENT.course, hash]
    );
    await q(
      `insert into notices (title, body, audience)
       select 'Welcome to the student portal', 'Your login and referral tools are ready. Check here for updates from the college.', 'all'
       where not exists (select 1 from notices)`
    );
  });
  console.log('Demo student ready: %s / %s', DEMO_STUDENT.email, DEMO_PASSWORD);
}
