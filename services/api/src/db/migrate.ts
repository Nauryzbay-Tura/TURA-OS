import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from './index.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../migrations');

export async function migrate(log = true) {
  const pool = getPool();
  await pool.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await pool.query('select name from schema_migrations')).rows.map((r) => r.name));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(sql);
      await c.query('insert into schema_migrations(name) values ($1)', [f]);
      await c.query('commit');
      if (log) console.log('applied', f);
    } catch (e) {
      await c.query('rollback');
      throw new Error(`migration ${f} failed: ${(e as Error).message}`);
    } finally {
      c.release();
    }
  }
}

/** Test helper: wipe and recreate the public schema. Refuses to run outside a *_test database. */
export async function resetDatabase() {
  const url = process.env.DATABASE_URL ?? '';
  if (!/_test\b/.test(url)) throw new Error('resetDatabase allowed only on *_test databases');
  await getPool().query('drop schema public cascade; create schema public;');
  await migrate(false);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  migrate().then(closePool).catch((e) => { console.error(e); process.exit(1); });
}
