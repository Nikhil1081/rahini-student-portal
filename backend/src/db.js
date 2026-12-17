import pg from 'pg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  // Render's external connection strings need SSL. Set DATABASE_SSL=true there.
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 10
});

// Superusers and BYPASSRLS roles ignore row-level security. When the app connects
// as one (for example the default `postgres` user in Docker), every request
// switches to this restricted role so the policies still apply.
const RLS_ROLE = 'rahini_rls';
let switchRole = false;

const CONTEXTS = new Set(['public', 'student', 'admin', 'auth', 'system']);

/**
 * Run `fn(q)` inside one transaction with the row-level security context set.
 * ctx: 'public' (no access to users, referrals or payments), 'student' (own rows only), 'admin' (everything), 'auth' (login and sign-up),
 * 'system' (startup tasks and internal checks).
 */
export async function withContext(ctx, userId, fn) {
  if (!CONTEXTS.has(ctx)) throw new Error(`Unknown database context: ${ctx}`);
  const client = await pool.connect();
  try {
    await client.query('begin');
    if (switchRole) await client.query(`set local role ${RLS_ROLE}`);
    await client.query("select set_config('app.ctx', $1, true), set_config('app.user_id', $2, true)", [ctx, userId || '']);
    const q = (text, params) => client.query(text, params);
    q.setContext = (nextCtx, nextUser = userId) => {
      if (!CONTEXTS.has(nextCtx)) throw new Error(`Unknown database context: ${nextCtx}`);
      return client.query("select set_config('app.ctx', $1, true), set_config('app.user_id', $2, true)", [nextCtx, nextUser || '']);
    };
    const result = await fn(q);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Plain query for public tables (courses, notices). It runs in the 'public'
// context, so users, referrals and payments return no rows here.
export const query = (text, params) => withContext('public', null, (q) => q(text, params));

export async function migrate() {
  const sql = readFileSync(path.join(here, 'schema.sql'), 'utf8');
  await pool.query(sql);

  const { rows } = await pool.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
  if (rows[0]?.rolsuper || rows[0]?.rolbypassrls) {
    try {
      await pool.query(`do $$ begin
        if not exists (select 1 from pg_roles where rolname = '${RLS_ROLE}') then
          create role ${RLS_ROLE} nologin;
        end if; end $$`);
      await pool.query(`grant usage on schema public to ${RLS_ROLE}`);
      await pool.query(`grant select, insert, update, delete on all tables in schema public to ${RLS_ROLE}`);
      await pool.query(`grant usage, select on all sequences in schema public to ${RLS_ROLE}`);
      await pool.query(`grant ${RLS_ROLE} to current_user`).catch(() => {});
      switchRole = true;
      console.log('Database login bypasses row-level security; requests run as the restricted role %s.', RLS_ROLE);
    } catch (err) {
      console.error('WARNING: could not set up the restricted database role. Row-level security is NOT enforced.', err.message);
    }
  }
}
