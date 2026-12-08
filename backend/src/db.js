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

export const query = (text, params) => pool.query(text, params);

export async function migrate() {
  const sql = readFileSync(path.join(here, 'schema.sql'), 'utf8');
  await pool.query(sql);
}
