// Data upgrades that need application secrets (so they cannot be plain SQL).
// Each step only touches rows that still need it, so it is safe on every start.
import { system } from './db.js';
import { emailIndex, encrypt, mobileIndex, referralCode } from './crypto.js';

const BATCH = 500;

export async function runBackfills() {
  let total = 0;

  // 1. Encrypt student mobile numbers, then clear the readable copy.
  for (;;) {
    const n = await system(async (q) => {
      const { rows } = await q(
        `select id, mobile from users where mobile is not null and mobile_enc is null limit ${BATCH} for update skip locked`
      );
      for (const r of rows) {
        await q('update users set mobile_enc = $2, mobile_bidx = $3, mobile = null where id = $1',
          [r.id, encrypt(r.mobile), mobileIndex(r.mobile)]);
      }
      return rows.length;
    });
    total += n;
    if (n < BATCH) break;
  }

  // 2. Encrypt contact details on referral leads.
  for (;;) {
    const n = await system(async (q) => {
      const { rows } = await q(
        `select id, friend_mobile, friend_email from referrals
         where (friend_mobile is not null and friend_mobile_enc is null) or (friend_email is not null and friend_email_enc is null)
         limit ${BATCH} for update skip locked`
      );
      for (const r of rows) {
        await q(
          `update referrals set friend_mobile_enc = coalesce($2, friend_mobile_enc), friend_mobile_bidx = coalesce($3, friend_mobile_bidx),
             friend_email_enc = coalesce($4, friend_email_enc), friend_email_bidx = coalesce($5, friend_email_bidx),
             friend_mobile = null, friend_email = null where id = $1`,
          [r.id, encrypt(r.friend_mobile), r.friend_mobile ? mobileIndex(r.friend_mobile) : null,
            encrypt(r.friend_email), r.friend_email ? emailIndex(r.friend_email) : null]
        );
      }
      return rows.length;
    });
    total += n;
    if (n < BATCH) break;
  }

  // 3. Every student gets a unique referral code.
  for (;;) {
    const n = await system(async (q) => {
      const { rows } = await q(`select id from users where role = 'student' and referral_code is null limit ${BATCH} for update skip locked`);
      for (const r of rows) await assignReferralCode(q, r.id);
      return rows.length;
    });
    total += n;
    if (n < BATCH) break;
  }

  if (total) console.log('Backfill updated %d rows (encryption and referral codes).', total);
}

/** Retries on the (rare) collision with an existing code. */
export async function assignReferralCode(q, userId) {
  for (let i = 0; i < 8; i++) {
    const code = referralCode();
    const { rowCount } = await q(
      `update users set referral_code = $2 where id = $1 and referral_code is null
         and not exists (select 1 from users where referral_code = $2)`,
      [userId, code]
    );
    if (rowCount) return code;
    const existing = await q('select referral_code from users where id = $1', [userId]);
    if (existing.rows[0]?.referral_code) return existing.rows[0].referral_code;
  }
  throw new Error('Could not assign a unique referral code');
}
