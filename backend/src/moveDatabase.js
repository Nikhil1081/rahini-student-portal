// One-time move to a new PostgreSQL database (for example from Render to Neon).
//
// Set NEW_DATABASE_URL and deploy. At start-up the server:
//   1. creates the tables in the new database (the normal migrations);
//   2. blocks writes on the old database, copies every table, and compares a
//      checksum of every table on both sides, all in one transaction;
//   3. starts on the new database, and only then marks the move complete.
// The old database is only read, never changed. If anything fails, nothing is
// kept in the new database, the start-up stops, and the version already running
// stays on the old database. Once the marker exists, the old database
// (DATABASE_URL) is never used again, so it may expire.
import pg from 'pg';
import { config } from './config.js';

const MARKER = 'database_move_complete';
const STARTED = 'database_move_copied'; // copied, but the server has not started on it yet: copy again
const HOLD_LOCK_MS = 120000; // the previous server version is shut down within this time
const qi = (s) => `"${String(s).replace(/"/g, '""')}"`;

/** Cleans a pasted connection string. Uses the direct (not pooled) Neon address, which LISTEN needs. */
export function parseTarget(raw) {
  const text = String(raw).trim().replace(/^psql\s+/, '').replace(/^['"]|['"]$/g, '');
  let url;
  try { url = new URL(text); } catch { throw new Error('NEW_DATABASE_URL is not a valid connection string. It must start with postgresql://'); }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error('NEW_DATABASE_URL must start with postgresql://');
  url.search = '';
  url.hostname = url.hostname.replace('-pooler.', '.');
  const isLocal = ['localhost', '127.0.0.1'].includes(url.hostname);
  return { connectionString: url.toString(), ssl: isLocal ? false : { rejectUnauthorized: true } };
}

/** Points the whole server at the new database. Call before db.js is loaded. */
export function useNewDatabase() {
  if (!config.newDatabaseUrl) return null;
  const old = { connectionString: config.databaseUrl, ssl: config.databaseSsl ? { rejectUnauthorized: false } : false };
  const target = parseTarget(config.newDatabaseUrl);
  config.databaseUrl = target.connectionString;
  config.databaseSsl = Boolean(target.ssl);
  config.databaseSslVerify = Boolean(target.ssl);
  return { old, target };
}

const tablesSql = `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations' order by 1`;
const columnsSql = `select column_name as name from information_schema.columns
  where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position`;
const fksSql = `select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent,
    (select array_agg(a.attname::text) from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any(c.conkey)) as cols
  from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
const checksum = async (client, table, cols) => (await client.query(
  `select count(*)::int as n, coalesce(md5(string_agg(h, '' order by h)), '') as sum
   from (select md5(to_jsonb(s)::text) as h from (select ${cols.map(qi).join(', ')} from ${qi(table)}) s) x`)).rows[0];

/** Parents before children. */
function copyOrder(tables, fks) {
  const left = new Set(tables);
  const order = [];
  while (left.size) {
    const ready = [...left].filter((t) => !fks.some((f) => f.child === t && f.parent !== t && left.has(f.parent)));
    if (!ready.length) throw new Error(`Tables refer to each other in a circle: ${[...left].join(', ')}`);
    for (const t of ready) { order.push(t); left.delete(t); }
  }
  return order;
}

/** Copies everything once. Run after migrate() on the new database. Returns null if already done. */
export async function copyOldDatabase({ old, target }, { holdMs = HOLD_LOCK_MS } = {}) {
  const dst = new pg.Client({ ...target, connectionTimeoutMillis: 30000 });
  await dst.connect();
  let src = null;
  let hold = false;
  try {
    await dst.query("set timezone = 'UTC'");
    await dst.query('begin');
    await dst.query("select set_config('app.ctx', 'system', true)");
    await dst.query('select pg_advisory_xact_lock(727201)');
    if ((await dst.query('select 1 from app_settings where key = $1', [MARKER])).rows.length) {
      await dst.query('rollback');
      return null;
    }
    const unfinished = (await dst.query('select 1 from app_settings where key = $1', [STARTED])).rows.length > 0;
    if (!unfinished && (await dst.query('select count(*)::int as n from users')).rows[0].n > 0) {
      throw new Error('The new database already contains accounts but no completed move. Use an empty database.');
    }

    src = new pg.Client({ ...old, connectionTimeoutMillis: 30000 });
    src.on('error', (err) => console.warn('Old database connection closed: %s', err.message));
    await src.connect();
    await src.query("set timezone = 'UTC'");
    await src.query('begin');
    await src.query("select set_config('app.ctx', 'system', true)");
    await src.query("set local lock_timeout = '30s'");
    const names = async (c) => (await c.query(tablesSql)).rows.map((r) => r.name);
    const tables = await names(src);
    const inTarget = new Set(await names(dst));
    const absent = tables.filter((t) => !inTarget.has(t));
    if (absent.length) throw new Error(`The new database has no table for: ${absent.join(', ')}`);

    // Nothing may be saved to the old database from here on, or it would be left behind.
    await src.query(`lock table ${tables.map(qi).join(', ')} in share mode`);
    const fks = (await dst.query(fksSql)).rows;
    await dst.query(`truncate ${[...inTarget].map(qi).join(', ')}`); // only the starter rows the migrations added

    let total = 0;
    for (const table of copyOrder(tables, fks)) {
      const cols = (await src.query(columnsSql, [table])).rows.map((r) => r.name);
      const list = cols.map(qi).join(', ');
      // Rows that point at other rows of the same table (referred_by) are linked afterwards.
      const self = [...new Set(fks.filter((f) => f.child === table && f.parent === table).flatMap((f) => f.cols))];
      const rows = (await src.query(`select to_jsonb(s)::text as j from (select ${list} from ${qi(table)}) s`)).rows.map((r) => r.j);
      for (let i = 0; i < rows.length; i += 500) {
        const batch = `[${rows.slice(i, i + 500).join(',')}]`;
        const values = cols.map((c) => (self.includes(c) ? 'null' : `r.${qi(c)}`)).join(', ');
        await dst.query(`insert into ${qi(table)} (${list}) overriding system value
          select ${values} from jsonb_populate_recordset(null::${qi(table)}, $1::jsonb) r`, [batch]);
      }
      for (const c of self) {
        for (let i = 0; i < rows.length; i += 500) {
          await dst.query(`update ${qi(table)} t set ${qi(c)} = r.${qi(c)}
            from jsonb_populate_recordset(null::${qi(table)}, $1::jsonb) r where t.id = r.id and r.${qi(c)} is not null`, [`[${rows.slice(i, i + 500).join(',')}]`]);
        }
      }
      const a = await checksum(src, table, cols);
      const b = await checksum(dst, table, cols);
      if (a.n !== b.n || a.sum !== b.sum) throw new Error(`Check failed for table ${table}: ${a.n} rows in the old database, ${b.n} in the new one.`);
      total += a.n;
    }

    // Continue every number series where the old database stopped.
    const seqs = (await src.query(`select schemaname, sequencename as name, last_value::text as last from pg_sequences where schemaname = 'public'`)).rows;
    for (const s of seqs) if (s.last) await dst.query('select setval($1::regclass, $2::bigint, true)', [`public.${qi(s.name)}`, s.last]);

    await dst.query(`insert into app_settings (key, value) values ($1, $2)`, [STARTED, JSON.stringify({ at: new Date().toISOString(), tables: tables.length, rows: total })]);
    await dst.query('commit');
    hold = true;
    return { tables: tables.length, rows: total };
  } catch (err) {
    await dst.query('rollback').catch(() => {});
    throw err;
  } finally {
    await dst.end().catch(() => {});
    if (src) {
      const release = async () => { await src.query('rollback').catch(() => {}); await src.end().catch(() => {}); };
      // Keep the old database closed for writing until the previous server version has stopped.
      if (hold && holdMs) setTimeout(release, holdMs).unref(); else await release();
    }
  }
}

/** Called once the server is running on the new database. From now on the old one is never used. */
export async function finishMove(system) {
  await system((q) => q('update app_settings set key = $1 where key = $2', [MARKER, STARTED]));
}
