import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { Db, one, q } from '../db/index.js';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const SESSION_COOKIE = 'tura_sid';
const SESSION_TTL_HOURS = 12;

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

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

export async function createSession(db: Db, userId: string, ip?: string, ua?: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await q(db, `insert into sessions_auth(id, user_id, expires_at, ip, user_agent)
               values ($1,$2, now() + ($3 || ' hours')::interval, $4, $5)`,
    [sha(token), userId, String(SESSION_TTL_HOURS), ip ?? null, ua ?? null]);
  return token;
}

export async function userIdFromToken(db: Db, token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const s = await one<{ user_id: string }>(db,
    `select user_id from sessions_auth where id=$1 and revoked_at is null and expires_at > now()`, [sha(token)]);
  return s?.user_id ?? null;
}

export async function revokeSession(db: Db, token: string) {
  await q(db, `update sessions_auth set revoked_at=now() where id=$1`, [sha(token)]);
}

export async function revokeAllUserSessions(db: Db, userId: string) {
  await q(db, `update sessions_auth set revoked_at=now() where user_id=$1 and revoked_at is null`, [userId]);
}
