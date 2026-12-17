import bcrypt from 'bcryptjs';
import { withContext } from './db.js';

// The single administrator. Only this account can see student and referral
// tables, contact details, analytics and exports.
export const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || 'nikhilofficial1324@gmail.com').trim().toLowerCase();

const RETIRED_DEMO_STAFF = ['admissions.demo@rahini.test', 'admin.demo@rahini.test'];

export const isAdminRow = (u) => Boolean(u && u.role === 'admin' && String(u.email).toLowerCase() === ADMIN_EMAIL);

/**
 * Runs at startup. Removes every other staff or admin account and creates or
 * updates the administrator from ADMIN_PASSWORD (set only in the server's
 * environment, never through the app).
 */
export async function bootstrapAdmin() {
  const password = process.env.ADMIN_PASSWORD || '';
  if (password && password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
  }

  await withContext('system', null, async (q) => {
    await q('delete from users where email = any($1)', [RETIRED_DEMO_STAFF]);
    // Nobody except the administrator keeps a staff or admin role. Bumping the
    // token version signs those accounts out everywhere.
    const demoted = await q(
      `update users set role = 'student', token_version = token_version + 1
       where role <> 'student' and lower(email) <> $1 returning email`,
      [ADMIN_EMAIL]
    );
    demoted.rows.forEach((r) => console.log('Removed staff access from %s', r.email));

    const { rows } = await q('select id, role, password_hash from users where lower(email) = $1', [ADMIN_EMAIL]);
    const existing = rows[0];

    if (!password) {
      if (!isAdminRow(existing && { ...existing, email: ADMIN_EMAIL })) {
        console.warn('No administrator account yet. Set ADMIN_PASSWORD to create %s.', ADMIN_EMAIL);
      }
      return;
    }

    const hash = await bcrypt.hash(password, 12);
    if (!existing) {
      await q(
        `insert into users (role, full_name, email, mobile, password_hash)
         values ('admin', $1, $2, $3, $4)`,
        [process.env.ADMIN_NAME || 'Administrator', ADMIN_EMAIL, process.env.ADMIN_MOBILE || '0000000000', hash]
      );
      console.log('Administrator account created for %s', ADMIN_EMAIL);
      return;
    }
    const samePassword = await bcrypt.compare(password, existing.password_hash);
    if (existing.role !== 'admin' || !samePassword) {
      await q(
        `update users set role = 'admin', student_id = null, course_id = null, password_hash = $1,
           reset_code_hash = null, reset_expires_at = null, token_version = token_version + 1
         where id = $2`,
        [hash, existing.id]
      );
      console.log('Administrator account updated for %s', ADMIN_EMAIL);
    }
  });
}
