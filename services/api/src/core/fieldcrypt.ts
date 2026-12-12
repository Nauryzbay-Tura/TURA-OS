import { DEV_FALLBACK_PASSPHRASE } from './crypto.js';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Field-level encryption for free-text clinical data (ADR-017).
 *
 * Format: enc:v1:<kid>:<iv b64>:<tag b64>:<ciphertext b64>, AES-256-GCM, 96-bit IV, 128-bit tag.
 * Key: TURA_DATA_KEY (64 hex chars) if set, otherwise derived from TURA_SECRET_KEY with HKDF (info "tura-field-v1").
 * Rotation: put the old key into TURA_DATA_KEY_PREVIOUS (comma-separated), set the new one, run `pnpm db:reencrypt`.
 *
 * Reads are transparent: db/index.ts `q()` decrypts every string value with the prefix (also inside jsonb).
 * Writes are explicit: call enc() on the parameters of the columns listed in ENCRYPTED_COLUMNS.
 * Plaintext written before encryption was enabled is read as-is and re-encrypted by the backfill script.
 */
export const PREFIX = 'enc:v1:';

/** Columns written encrypted. Not encrypted on purpose: names/phones (search, dedupe), numeric scales and vitals (analytics in SQL). */
export const ENCRYPTED_COLUMNS: Record<string, string[]> = {
  clinical_profiles: ['comorbidities', 'history', 'contraindications', 'red_flags'],
  therapy_sessions: ['goals', 'interventions', 'patient_response', 'observations', 'safety_notes', 'family_recommendations', 'next_plan'],
  treatment_plans: ['summary', 'approaches', 'precautions', 'change_reason'],
  incidents: ['description'],
  supervision_requests: ['question', 'answer'],
  communications: ['summary'],
  documents: ['body_md'],
  course_outcomes: ['goals_note'],
  patient_feedback: ['text'],
  leads: ['preliminary_info'],
  notifications: ['body'],
};

type K = { kid: string; key: Buffer };
let cache: { primary: K; all: Map<string, Buffer> } | null = null;

function mk(key: Buffer): K { return { key, kid: createHash('sha256').update(key).digest('hex').slice(0, 8) }; }
function parseHexKey(h: string, name: string): Buffer {
  const s = h.trim(); const b = Buffer.from(s, 'hex'); // Buffer stops at the first non-hex char
  if (s.length !== 64 || b.length !== 32) throw new Error(`${name} must be 64 hex characters (32 bytes)`);
  return b;
}

function keys() {
  if (cache) return cache;
  let primary: K;
  if (process.env.TURA_DATA_KEY) primary = mk(parseHexKey(process.env.TURA_DATA_KEY, 'TURA_DATA_KEY'));
  else {
    const secret = process.env.TURA_SECRET_KEY ?? (process.env.NODE_ENV === 'production' ? '' : DEV_FALLBACK_PASSPHRASE);
    if (secret.length < 32) throw new Error('TURA_SECRET_KEY (>= 32 chars) or TURA_DATA_KEY must be set');
    primary = mk(Buffer.from(hkdfSync('sha256', secret, 'tura-os', 'tura-field-v1', 32)));
  }
  const all = new Map<string, Buffer>([[primary.kid, primary.key]]);
  for (const h of (process.env.TURA_DATA_KEY_PREVIOUS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const k = mk(parseHexKey(h, 'TURA_DATA_KEY_PREVIOUS')); all.set(k.kid, k.key);
  }
  cache = { primary, all };
  return cache;
}

/** For tests: forget cached keys after changing env. */
export function resetKeys() { cache = null; }
export function primaryKid() { return keys().primary.kid; }

export function isEncrypted(v: unknown): v is string { return typeof v === 'string' && v.startsWith(PREFIX); }

/** Encrypt a value for an ENCRYPTED_COLUMNS column. null/undefined/'' pass through; already-encrypted values are kept. */
export function enc<T extends string | null | undefined>(v: T): T {
  if (v == null || v === '' || isEncrypted(v)) return v;
  const { primary } = keys();
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', primary.key, iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(String(v), 'utf8'), c.final()]);
  return `${PREFIX}${primary.kid}:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}` as T;
}

export function dec(v: string): string {
  if (!isEncrypted(v)) return v;
  const [kid, iv, tag, ct] = v.slice(PREFIX.length).split(':');
  const key = keys().all.get(kid);
  if (!key) throw new Error(`Encrypted field uses unknown key ${kid}: set TURA_DATA_KEY_PREVIOUS`);
  const t = Buffer.from(tag, 'base64');
  if (t.length !== 16) throw new Error('invalid auth tag');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAuthTag(t);
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/** Decrypt every prefixed string in a value (rows, arrays, parsed jsonb). Other values are returned unchanged. */
export function decDeep<T>(v: T): T {
  if (typeof v === 'string') return (isEncrypted(v) ? dec(v) : v) as T;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = decDeep(v[i]); return v; }
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    for (const k of Object.keys(v)) (v as any)[k] = decDeep((v as any)[k]);
  }
  return v;
}

/** Copy of obj with the named string fields encrypted (for jsonb snapshots such as session_report_history). */
export function encFields<T extends Record<string, any>>(obj: T, fields: string[]): T {
  const o: any = { ...obj };
  for (const f of fields) if (typeof o[f] === 'string') o[f] = enc(o[f]);
  return o;
}
