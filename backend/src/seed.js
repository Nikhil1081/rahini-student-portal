import { system } from './db.js';
import { encrypt, mobileIndex } from './crypto.js';
import { hashPassword } from './passwords.js';
import { assignReferralCode } from './backfill.js';

// One demo student for testing. Turn off with SEED_DEMO=false for real use.
// The password comes from SEED_DEMO_PASSWORD; without it no demo account is made.
const DEMO = { email: 'student.demo@rahini.test', name: 'Demo Student', course: 'dmlt', mobile: '9999999999' };

export async function seedDemo() {
  const password = process.env.SEED_DEMO_PASSWORD;
  if (!password) {
    console.log('SEED_DEMO is on but SEED_DEMO_PASSWORD is not set: no demo account created.');
    return;
  }
  const hash = await hashPassword(password);
  await system(async (q) => {
    const { rows } = await q(
      `insert into users (student_id, role, full_name, email, mobile_enc, mobile_bidx, course_id, password_hash, email_verified_at)
       values ('RPMC-DEMO-0001', 'student', $1, $2, $3, $4, $5, $6, now())
       on conflict (email) do update set password_hash = excluded.password_hash
       returning id`,
      [DEMO.name, DEMO.email, encrypt(DEMO.mobile), mobileIndex(DEMO.mobile), DEMO.course, hash]);
    await assignReferralCode(q, rows[0].id);
    await q(`insert into notices (title, body, audience)
             select 'Welcome to the student portal', 'Your login and referral tools are ready. Check here for updates from the college.', 'all'
             where not exists (select 1 from notices)`);
  });
  console.log('Demo student ready: %s (password from SEED_DEMO_PASSWORD)', DEMO.email);
}
