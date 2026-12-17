// The single administrator (ADMIN_EMAIL). Only this account can see student
// records, referral data, analytics, exports, health, audit logs and API keys.
import { config } from './config.js';
import { system } from './db.js';
import { encrypt, mobileIndex } from './crypto.js';
import { hashPassword } from './passwords.js';
import { audit } from './audit.js';

export const ADMIN_EMAIL = config.adminEmail;
export { isAdminRow } from './sessions.js';

const RETIRED_DEMO_STAFF = ['admissions.demo@rahini.test', 'admin.demo@rahini.test'];

/**
 * Runs at start-up:
 * - removes old demo staff and every other staff/admin role (signing them out);
 * - creates the administrator from ADMIN_PASSWORD if the account does not exist.
 *   After that the admin changes the password in the app or by email reset;
 *   ADMIN_PASSWORD_FORCE_RESET=true overwrites it once (break-glass).
 * - ADMIN_MFA_RESET=true clears the admin's two-factor (lost phone), once.
 */
export async function bootstrapAdmin() {
  const force = ['1', 'true', 'yes'].includes(String(process.env.ADMIN_PASSWORD_FORCE_RESET || '').toLowerCase());
  await system(async (q) => {
    await q('delete from users where email = any($1)', [RETIRED_DEMO_STAFF]);
    const demoted = await q(
      `update users set role = 'student', token_version = token_version + 1
       where role <> 'student' and lower(email) <> $1 returning email`, [ADMIN_EMAIL]);
    for (const r of demoted.rows) {
      console.log('Removed staff access from %s', r.email);
      await audit(q, { actor: 'system', action: 'staff_role_removed', targetType: 'user', targetId: r.email });
    }

    const { rows } = await q('select id, role from users where lower(email) = $1', [ADMIN_EMAIL]);
    const existing = rows[0];
    if (!existing) {
      if (!config.adminPassword) {
        console.warn('No administrator account yet. Set ADMIN_PASSWORD to create %s.', ADMIN_EMAIL);
        return;
      }
      const ins = await q(
        `insert into users (role, full_name, email, mobile_enc, mobile_bidx, password_hash, email_verified_at, password_changed_at)
         values ('admin', $1, $2, $3, $4, $5, now(), now()) returning id`,
        [process.env.ADMIN_NAME || 'Administrator', ADMIN_EMAIL,
          process.env.ADMIN_MOBILE ? encrypt(process.env.ADMIN_MOBILE) : null,
          process.env.ADMIN_MOBILE ? mobileIndex(process.env.ADMIN_MOBILE) : null,
          await hashPassword(config.adminPassword)]
      );
      await audit(q, { actor: 'system', action: 'admin_created', targetType: 'user', targetId: ins.rows[0].id });
      console.log('Administrator account created for %s', ADMIN_EMAIL);
      return;
    }
    if (existing.role !== 'admin') {
      await q(`update users set role = 'admin', student_id = null, course_id = null, referral_code = null,
                 token_version = token_version + 1 where id = $1`, [existing.id]);
      await audit(q, { actor: 'system', action: 'admin_role_restored', targetType: 'user', targetId: existing.id });
    }
    if (force && config.adminPassword) {
      await q(`update users set password_hash = $2, password_changed_at = now(), token_version = token_version + 1,
                 failed_logins = 0, locked_until = null where id = $1`, [existing.id, await hashPassword(config.adminPassword)]);
      await q('update auth_sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [existing.id]);
      await audit(q, { actor: 'system', action: 'admin_password_force_reset', targetType: 'user', targetId: existing.id });
      console.log('ADMIN_PASSWORD_FORCE_RESET applied. Remove that variable now.');
    }
    if (config.adminMfaReset) {
      await q('update users set mfa_secret_enc = null, mfa_pending_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null, token_version = token_version + 1 where id = $1', [existing.id]);
      await audit(q, { actor: 'system', action: 'admin_mfa_reset', targetType: 'user', targetId: existing.id });
      console.log('ADMIN_MFA_RESET applied. Remove that variable now.');
    }
  });
}
