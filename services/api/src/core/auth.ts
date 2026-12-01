import { randomBytes, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Db, one, q } from '../db/index.js';
import { sha256 } from './crypto.js';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const SESSION_COOKIE = 'tura_sid';
export const SESSION_TTL_HOURS = 12;
export const SESSION_IDLE_MINUTES = 120;
export const MFA_PENDING_MINUTES = 10;
export const LOCK_AFTER_FAILURES = 5;
export const LOCK_MINUTES = 15;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, s, h] = stored.split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const expected = Buffer.from(h, 'base64');
  const got = await scrypt(pw, Buffer.from(s, 'base64'), expected.length);
  return timingSafeEqual(expected, got);
}

export async function createSession(db: Db, userId: string, ip?: string, ua?: string, mfaPending = false): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await q(db, `insert into sessions_auth(id, user_id, expires_at, ip, user_agent, mfa_pending)
               values ($1,$2, now() + make_interval(mins => $3), $4, $5, $6)`,
    [sha256(token), userId, mfaPending ? MFA_PENDING_MINUTES : SESSION_TTL_HOURS * 60, ip ?? null, ua ?? null, mfaPending]);
  return token;
}

export interface SessionInfo { id: string; userId: string; mfaPending: boolean }

/** Valid = not revoked, not expired, not idle longer than SESSION_IDLE_MINUTES. Touches last_seen_at (max once a minute). */
export async function sessionFromToken(db: Db, token: string | undefined): Promise<SessionInfo | null> {
  if (!token) return null;
  const s = await one(db, `update sessions_auth set last_seen_at = case when last_seen_at < now() - interval '1 minute' then now() else last_seen_at end
                            where id=$1 and revoked_at is null and expires_at > now() and last_seen_at > now() - make_interval(mins => $2)
                            returning id, user_id, mfa_pending`, [sha256(token), SESSION_IDLE_MINUTES]);
  return s ? { id: s.id, userId: s.user_id, mfaPending: s.mfa_pending } : null;
}

export async function userIdFromToken(db: Db, token: string | undefined): Promise<string | null> {
  const s = await sessionFromToken(db, token);
  return s && !s.mfaPending ? s.userId : null;
}

export async function revokeSession(db: Db, token: string) {
  await q(db, `update sessions_auth set revoked_at=now() where id=$1`, [sha256(token)]);
}

export async function revokeAllUserSessions(db: Db, userId: string, exceptId?: string) {
  await q(db, `update sessions_auth set revoked_at=now() where user_id=$1 and revoked_at is null and id is distinct from $2`, [userId, exceptId ?? null]);
}

export const sessionIdOf = (token: string) => sha256(token);
