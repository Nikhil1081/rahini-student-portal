// The single administrator (ADMIN_EMAIL). Only this account can see student
// records, referral data, analytics, exports, health, audit logs and API keys.
import { config } from './config.js';
import { system } from './db.js';
import { encrypt, mobileIndex } from './crypto.js';
import { hashPassword, passwordProblem, verifyPassword } from './passwords.js';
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
    // No hidden staff: only ADMIN_EMAIL may be 'admin' and only OWNER_EMAIL may be 'owner'.
    const demoted = await q(
      `update users set role = 'student', token_version = token_version + 1
       where role <> 'student' and not (role = 'admin' and lower(email) = $1) and not (role = 'owner' and lower(email) = $2)
       returning email`, [ADMIN_EMAIL, config.ownerEmail || '-']);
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

/**
 * Creates the Rahini College owner (COLLEGE_OWNER) at start-up, or securely
 * upgrades an existing account with OWNER_EMAIL. No password is ever stored in
 * code: the owner gets a single-use invitation link to choose one, or, if
 * OWNER_TEMP_PASSWORD is set, signs in with it once and must change it.
 */
export async function bootstrapOwner() {
  const email = config.ownerEmail;
  if (!email) return null;
  const { issueEmailToken, resetUrl } = await import('./routes/auth.js');
  const { enqueueEmail } = await import('./jobs.js');
  return system(async (q) => {
    const existing = (await q('select id, role, is_demo, password_changed_at from users where lower(email) = $1', [email])).rows[0];
    if (existing?.is_demo) { console.error('OWNER_EMAIL belongs to a demonstration record; owner not created.'); return null; }
    if (existing?.role === 'owner' && config.ownerSetPassword) {
      // Set by the super administrator through the server settings. Applied once:
      // if the password already matches, nothing changes. Never logged.
      const problem = passwordProblem(config.ownerSetPassword);
      if (problem) console.error('OWNER_SET_PASSWORD not applied: %s', problem);
      else {
        const cur = (await q('select password_hash from users where id = $1', [existing.id])).rows[0];
        if (!(await verifyPassword(cur.password_hash, config.ownerSetPassword)).ok) {
          await q(`update users set password_hash = $2, must_change_password = false, password_changed_at = now(), failed_logins = 0,
                     locked_until = null, token_version = token_version + 1 where id = $1`, [existing.id, await hashPassword(config.ownerSetPassword)]);
          await q('update auth_sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [existing.id]);
          await audit(q, { actor: 'system', action: 'owner_password_set_by_administrator', targetType: 'user', targetId: existing.id, details: { role: 'COLLEGE_OWNER' } });
          console.log('OWNER_SET_PASSWORD applied. Remove that variable now.');
        }
      }
    }
    if (existing?.role === 'owner') {
      // The owner signs in and sets a password in the app; no invitation email is needed.
      await q(`update jobs set status = 'blocked', last_error = 'not needed: owner sets the password in the app', finished_at = now()
               where status = 'queued' and payload->>'template' = 'owner_invite'`);
      return existing.id;
    }
    if (existing?.role === 'admin') { console.error('OWNER_EMAIL is the administrator account; owner not created.'); return null; }
    let id;
    if (existing) {
      // Upgrade: the account keeps its password; all its sessions end so the new role applies at once.
      await q(`update users set role = 'owner', student_id = null, course_id = null, referral_code = null,
                 token_version = token_version + 1 where id = $1`, [existing.id]);
      await q('update auth_sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [existing.id]);
      await audit(q, { actor: 'system', action: 'owner_role_granted', targetType: 'user', targetId: existing.id, details: { role: 'COLLEGE_OWNER', upgradedFrom: existing.role } });
      console.log('College owner role granted to the existing account %s', email);
      return existing.id;
    }
    const temp = config.ownerTempPassword;
    const ins = await q(
      `insert into users (role, full_name, email, password_hash, must_change_password, password_changed_at)
       values ('owner', $1, $2, $3, $4, case when $4 then now() else null end) returning id`,
      [config.ownerName, email, temp ? await hashPassword(temp) : '!invited', Boolean(temp)]);
    id = ins.rows[0].id;
    await audit(q, { actor: 'system', action: 'owner_created', targetType: 'user', targetId: id, details: { role: 'COLLEGE_OWNER', temporaryPassword: Boolean(temp) } });
    if (temp) {
      console.log('College owner account created for %s; first sign-in with the temporary password, then a new password in the app.', email);
    } else {
      const token = await issueEmailToken(q, id, 'invite', 'system');
      await enqueueEmail(q, 'owner_invite', email, { name: config.ownerName, url: resetUrl(token), hours: config.ownerInviteHours });
      console.log('College owner account created for %s; invitation email queued.', email);
    }
    return id;
  });
}
