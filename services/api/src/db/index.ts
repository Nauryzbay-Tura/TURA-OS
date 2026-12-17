import pg from 'pg';
import { decDeep } from '../core/fieldcrypt.js';

// BIGINT (int8) → JS number. Safe: money is stored in tiyn and checked with Number.isSafeInteger.
pg.types.setTypeParser(20, (v) => Number(v));
// NUMERIC → number (scores, totals; not money)
pg.types.setTypeParser(1700, (v) => Number(v));
// DATE → keep as 'YYYY-MM-DD' string (avoid TZ shifts)
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.Pool | pg.PoolClient;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL ?? 'postgres://postgres@localhost/tura_dev?host=/tmp';
    pool = new pg.Pool({ connectionString: url, max: 10 });
  }
  return pool;
}

export async function closePool() {
  if (pool) { await pool.end(); pool = null; }
}

/** Parameterised query only — never interpolate user input into SQL text. */
export async function q<T = any>(db: Db, text: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query(text, params as any[]);
  return decDeep(r.rows) as T[]; // transparent field decryption (core/fieldcrypt.ts)
}

export async function one<T = any>(db: Db, text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(db, text, params);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
