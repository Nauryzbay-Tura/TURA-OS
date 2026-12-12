import { fileURLToPath } from 'node:url';
import { closePool, getPool } from './index.js';
import { dec, ENCRYPTED_COLUMNS, enc, isEncrypted, PREFIX, primaryKid } from '../core/fieldcrypt.js';

const SNAPSHOT_FIELDS = ['goals', 'interventions', 'patientResponse', 'observations', 'safetyNotes', 'familyRecommendations', 'nextPlan'];

/**
 * Encrypts plaintext left from before encryption was enabled and re-encrypts values under an old key (rotation).
 * Idempotent; safe to run on every start. Uses raw pool queries (no auto-decryption) and one transaction per table.
 */
export async function reencrypt(log = console.log) {
  const pool = getPool(); const kid = primaryKid(); const counts: Record<string, number> = {};
  const needs = (v: unknown) => typeof v === 'string' && v !== '' && (!isEncrypted(v) || !v.startsWith(`${PREFIX}${kid}:`));
  for (const [table, cols] of Object.entries(ENCRYPTED_COLUMNS)) {
    const c = await pool.connect();
    try {
      await c.query('begin'); await c.query(`set local tura.reencrypt = 'on'`);
      const where = cols.map((col) => `(${col} is not null and ${col} <> '' and ${col} not like $1)`).join(' or ');
      const rows = (await c.query(`select ctid::text as rid, ${cols.join(', ')} from ${table} where ${where} for update`, [`${PREFIX}${kid}:%`])).rows;
      for (const r of rows) {
        const sets: string[] = []; const vals: unknown[] = [r.rid];
        for (const col of cols) if (needs(r[col])) { vals.push(enc(dec(r[col]))); sets.push(`${col}=$${vals.length}`); }
        if (sets.length) await c.query(`update ${table} set ${sets.join(', ')} where ctid=$1::tid`, vals);
      }
      counts[table] = rows.length;
      await c.query('commit');
    } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  }
  // jsonb snapshots of report versions
  const snaps = (await pool.query(`select id, snapshot from session_report_history`)).rows;
  let n = 0;
  for (const s of snaps) {
    const o = s.snapshot ?? {}; let changed = false;
    for (const f of SNAPSHOT_FIELDS) if (needs(o[f])) { o[f] = enc(dec(o[f])); changed = true; }
    if (changed) { await pool.query(`update session_report_history set snapshot=$2 where id=$1`, [s.id, JSON.stringify(o)]); n++; }
  }
  counts.session_report_history = n;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total) await pool.query(`insert into audit_log(action, entity, details) values ('security.reencrypt', 'database', $1)`, [JSON.stringify({ keyId: kid, rows: counts })]);
  log(`reencrypt: key ${kid}, rows updated: ${total}`, counts);
  return counts;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  reencrypt().then(() => closePool()).catch(async (e) => { console.error(e); await closePool(); process.exit(1); });
}
