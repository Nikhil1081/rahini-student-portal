// Rollback helper: writes readable phone numbers back into users.mobile and
// referrals.friend_mobile / friend_email from the encrypted columns.
// Only for rolling the application back to a release older than 002.
//   DATABASE_URL=... DATA_ENCRYPTION_KEY=... BLIND_INDEX_KEY=... JWT_SECRET=... node scripts/decrypt-mobiles.mjs
const { system, pool } = await import('../src/db.js');
const { decrypt } = await import('../src/crypto.js');
let n = 0;
await system(async (q) => {
  const users = await q('select id, mobile_enc from users where mobile_enc is not null and mobile is null');
  for (const u of users.rows) { await q('update users set mobile = $2 where id = $1', [u.id, decrypt(u.mobile_enc)]); n += 1; }
  const leads = await q('select id, friend_mobile_enc, friend_email_enc from referrals where friend_mobile_enc is not null and friend_mobile is null');
  for (const l of leads.rows) {
    await q('update referrals set friend_mobile = $2, friend_email = $3 where id = $1', [l.id, decrypt(l.friend_mobile_enc), l.friend_email_enc ? decrypt(l.friend_email_enc) : null]);
    n += 1;
  }
});
console.log('Restored %d readable values.', n);
await pool.end();
