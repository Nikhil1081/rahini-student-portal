// Synthetic data for load testing in a STAGING database. Never run against production.
//   DATABASE_URL=... DATA_ENCRYPTION_KEY=... BLIND_INDEX_KEY=... JWT_SECRET=... node loadtest/seed.mjs 5000
// Creates N synthetic students (emails end in @loadtest.invalid), some referral
// links between them, verification tokens for the email-verification flow, and
// writes loadtest/fixtures.json for k6 (no real data).
import { writeFileSync } from 'node:fs';
import crypto from 'node:crypto';

const N = Number(process.argv[2] || 5000);
if (/render\.com|prod/i.test(process.env.DATABASE_URL || '') && process.env.I_KNOW_THIS_IS_STAGING !== 'yes') {
  console.error('Refusing to seed what looks like a production database.');
  process.exit(1);
}
const { migrate, system, pool } = await import('../backend/src/db.js');
const { runBackfills } = await import('../backend/src/backfill.js');
const { bootstrapAdmin } = await import('../backend/src/admin.js');
const { encrypt, mobileIndex, referralCode, randomToken, sha256 } = await import('../backend/src/crypto.js');
const { hashPassword } = await import('../backend/src/passwords.js');
const { createSession } = await import('../backend/src/sessions.js');

await migrate();
await runBackfills();
await bootstrapAdmin();

const PASSWORD = 'LoadTest123';
const hash = await hashPassword(PASSWORD); // one hash reused: seeding speed, not realism, matters here
const t0 = Date.now();
const codes = [];
const verifyTokens = [];

await system(async (q) => {
  await q("delete from users where email like '%@loadtest.invalid'");
  for (let start = 0; start < N; start += 500) {
    const rows = [];
    for (let i = start; i < Math.min(N, start + 500); i++) {
      const mobile = `6${String(100000000 + i).padStart(9, '0')}`;
      const code = referralCode();
      codes.push(code);
      rows.push([`Synthetic Student ${i}`, `synth${i}@loadtest.invalid`, encrypt(mobile), mobileIndex(mobile), ['dmlt', 'otat', 'dmit', 'ddt'][i % 4], hash, code,
        new Date(Date.now() - (N - i) * 60000).toISOString(), i % 3 === 0 ? new Date().toISOString() : null]);
    }
    const values = rows.map((_, j) => `('RPMC-LT-' || lpad(nextval('student_number_seq')::text, 6, '0'), $${j * 9 + 1}, $${j * 9 + 2}, $${j * 9 + 3}, $${j * 9 + 4}, $${j * 9 + 5}, $${j * 9 + 6}, $${j * 9 + 7}, $${j * 9 + 8}::timestamptz, $${j * 9 + 9}::timestamptz)`).join(',');
    await q(`insert into users (student_id, full_name, email, mobile_enc, mobile_bidx, course_id, password_hash, referral_code, created_at, email_verified_at)
             values ${values}`, rows.flat());
  }
  // Every 5th student was referred by an earlier one.
  await q(`insert into referral_registrations (referee_id, referrer_id, code_used, status, created_at)
           select r.id, p.id, p.referral_code, case when r.n % 3 = 0 then 'approved' else 'pending' end, r.created_at
           from (select id, created_at, row_number() over (order by created_at) as n from users where email like '%@loadtest.invalid') r
           join (select id, referral_code, row_number() over (order by created_at) as n from users where email like '%@loadtest.invalid') p
             on p.n = greatest(1, (r.n / 7))
           where r.n % 5 = 0 and r.id <> p.id
           on conflict (referee_id) do nothing`);
  await q('update users u set referred_by = r.referrer_id from referral_registrations r where r.referee_id = u.id');
  const unverified = await q("select id from users where email like '%@loadtest.invalid' and email_verified_at is null limit 2000");
  for (const u of unverified.rows) {
    const token = randomToken(32);
    verifyTokens.push(token);
    await q(`insert into email_tokens (user_id, purpose, token_hash, expires_at) values ($1, 'verify', $2, now() + interval '2 days')`, [u.id, sha256(token)]);
  }
});

const admin = await system(async (q) => {
  const a = (await q('select * from users where role = $1', ['admin'])).rows[0];
  if (!a) throw new Error('Set ADMIN_PASSWORD so the administrator exists.');
  // Staging only: mark the admin as enrolled in two-factor so k6 can use a session directly.
  await q("update users set mfa_enabled_at = coalesce(mfa_enabled_at, now()), mfa_secret_enc = coalesce(mfa_secret_enc, $2) where id = $1", [a.id, encrypt('JBSWY3DPEHPK3PXP')]);
  return createSession(q, a, { ip: '127.0.0.1', userAgent: 'k6' });
});

writeFileSync(new URL('./fixtures.json', import.meta.url), JSON.stringify({
  users: N, password: PASSWORD, codes, verifyTokens, adminAccessToken: admin.accessToken, adminRefreshToken: admin.refreshToken, runId: crypto.randomUUID().slice(0, 8)
}));
console.log('Seeded %d synthetic students in %d s; fixtures written.', N, Math.round((Date.now() - t0) / 1000));
await pool.end();
