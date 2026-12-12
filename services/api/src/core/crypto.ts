import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Application-level encryption for small secrets (TOTP seeds). Key from TURA_SECRET_KEY (32+ chars).
 * Production refuses to start without it (see server.ts); development uses a fixed, clearly marked dev key.
 */
/** Development/test fallback only; production refuses to start without TURA_SECRET_KEY. */
export const DEV_FALLBACK_PASSPHRASE = 'DEV-ONLY-tura-os-insecure-key-do-not-use-in-prod';
function key(): Buffer {
  const k = process.env.TURA_SECRET_KEY ?? (process.env.NODE_ENV === 'production' ? '' : DEV_FALLBACK_PASSPHRASE);
  if (k.length < 32) throw new Error('TURA_SECRET_KEY must be set (>= 32 chars)');
  return createHash('sha256').update(k).digest();
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}

export function decrypt(blob: string): string {
  const [v, iv, tag, data] = blob.split('.');
  if (v !== 'v1') throw new Error('unknown ciphertext version');
  const t = Buffer.from(tag, 'base64');
  if (t.length !== 16) throw new Error('invalid auth tag');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAuthTag(t);
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

// ── RFC 4648 base32 + RFC 6238 TOTP (SHA-1, 30 s, 6 digits — compatible with Google Authenticator etc.) ──
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) { const i = B32.indexOf(ch); if (i < 0) throw new Error('bad base32'); value = (value << 5) | i; bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

export function newTotpSecret(): string { return base32Encode(randomBytes(20)); }

export function totp(secretB32: string, at = Date.now(), step = 30): string {
  const counter = Math.floor(at / 1000 / step);
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
  return code;
}

/** Accepts the current step and ±1 step (clock drift). */
export function verifyTotp(secretB32: string, code: string, at = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  for (const d of [-1, 0, 1]) {
    const exp = totp(secretB32, at + d * 30_000);
    if (timingSafeEqual(Buffer.from(exp), Buffer.from(code))) return true;
  }
  return false;
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// ── Password policy ──
const COMMON = ['password', 'qwerty', '123456', '12345678', '123456789', 'tura', 'admin', 'astana', 'kazakhstan', 'iloveyou', '11111111', 'parol'];
export function checkPassword(pw: string, email?: string): string | null {
  if (pw.length < 12) return 'Пароль должен быть не короче 12 символов';
  if (pw.length > 200) return 'Слишком длинный пароль';
  const low = pw.toLowerCase();
  if (COMMON.some((c) => low.includes(c) && low.split(c).join('').length < 6)) return 'Пароль слишком простой';
  // Input length is capped at 200 above; these regexes are linear — not a ReDoS vector.
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  if (/^(.)\1+$/.test(pw)) return 'Пароль слишком простой';
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 3 && low.includes(local)) return 'Пароль не должен содержать имя учётной записи';
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  const classes = [/[a-zа-яё]/, /[A-ZА-ЯЁ]/, /\d/, /[^\wа-яё]/i].filter((r) => r.test(pw)).length;
  if (classes < 2) return 'Используйте хотя бы два типа символов (буквы, цифры, знаки)';
  return null;
}
