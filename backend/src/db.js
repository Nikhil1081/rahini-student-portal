import pg from 'pg';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(here, '..', 'migrations');

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  max: config.dbPoolMax,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000, // no request can hold a connection on one query for long
  query_timeout: 12000
});
pool.on('error', (err) => console.error('idle database client error', err.message));

// Superusers and BYPASSRLS roles ignore row-level security. When the app connects
// as one (for example `postgres` in Docker), requests switch to this restricted role.
const RLS_ROLE = 'rahini_rls';
let switchRole = false;

const CONTEXTS = new Set(['public', 'student', 'admin', 'auth', 'system']);

/**
 * Run `fn(q)` in one transaction with the row-level security context set.
 * ctx: 'public' (no access to private tables), 'student' (own rows only),
 * 'admin' (everything), 'auth' (login and sign-up), 'system' (server internals).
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

// Public tables only (courses, notices). Private tables return no rows here.
export const query = (text, params) => withContext('public', null, (q) => q(text, params));
export const system = (fn) => withContext('system', null, fn);

/** Applies migrations/NNN_*.sql in order, once each, under an advisory lock. */
export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock(727001)'); // one instance migrates at a time
    await client.query(`create table if not exists schema_migrations (
      name text primary key, applied_at timestamptz not null default now())`);
    const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name));
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('begin');
      try {
        await client.query("select set_config('app.ctx', 'system', true)");
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
        console.log('Applied migration %s', file);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed and was rolled back: ${err.message}`);
      }
    }

    const { rows } = await client.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
    if (rows[0]?.rolsuper || rows[0]?.rolbypassrls) {
      try {
        await client.query(`do $$ begin
          if not exists (select 1 from pg_roles where rolname = '${RLS_ROLE}') then create role ${RLS_ROLE} nologin; end if; end $$`);
        await client.query(`grant usage on schema public to ${RLS_ROLE}`);
        await client.query(`grant select, insert, update, delete on all tables in schema public to ${RLS_ROLE}`);
        await client.query(`grant usage, select on all sequences in schema public to ${RLS_ROLE}`);
        await client.query(`grant ${RLS_ROLE} to current_user`).catch(() => {});
        switchRole = true;
        console.log('Database login bypasses row-level security; requests run as the restricted role %s.', RLS_ROLE);
      } catch (err) {
        console.error('WARNING: could not set up the restricted database role. Row-level security is NOT enforced.', err.message);
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock(727001)').catch(() => {});
    client.release();
  }
}

export const poolStats = () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: config.dbPoolMax });
