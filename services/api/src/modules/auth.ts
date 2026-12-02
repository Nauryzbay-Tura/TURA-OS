import { FastifyInstance, FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { getPool, one, q, tx } from '../db/index.js';
import {
  verifyPassword, createSession, revokeSession, SESSION_COOKIE, SESSION_TTL_HOURS, hashPassword, sessionFromToken,
  revokeAllUserSessions, sessionIdOf, LOCK_AFTER_FAILURES, LOCK_MINUTES,
} from '../core/auth.js';
import { audit } from '../core/audit.js';
import { HttpError, badRequest, conflict, hidden } from '../core/errors.js';
import { auth, parse } from '../app.js';
import { ROLE_MATRIX, requirePerm } from '../core/rbac.js';
import { encrypt, decrypt, newTotpSecret, verifyTotp, sha256, checkPassword } from '../core/crypto.js';

const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86);
const GENERIC = 'Неверный email или пароль';

function setCookie(reply: FastifyReply, token: string, maxAgeSec: number) {
  reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/', secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production', maxAge: maxAgeSec });
}

async function consumeSecondFactor(userId: string, code: string): Promise<'totp' | 'recovery' | null> {
  const db = getPool();
  const u = await one(db, `select totp_secret from users where id=$1 and mfa_enabled`, [userId]);
  if (!u?.totp_secret) return null;
  if (verifyTotp(decrypt(u.totp_secret), code.trim())) return 'totp';
  const norm = code.replace(/[\s-]/g, '').toLowerCase();
  const used = await q(db, `update mfa_recovery_codes set used_at=now() where user_id=$1 and code_hash=$2 and used_at is null returning id`, [userId, sha256(norm)]);
  return used.length ? 'recovery' : null;
}

export async function authRoutes(app: FastifyInstance) {
  const db = getPool();

  app.post('/auth/login', { config: { rateLimit: { max: Number(process.env.LOGIN_RATE_LIMIT ?? 10), timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(200) }), req.body);
    const u = await one(db, `select id, organization_id, password_hash, mfa_enabled, coalesce(locked_until > now(), false) as locked from users where lower(email)=lower($1) and is_active`, [b.email]);
    const ok = u ? await verifyPassword(b.password, u.password_hash) : (await verifyPassword(b.password, DUMMY_HASH), false);
    await q(db, `insert into login_attempts(email, ip, success) values ($1,$2,$3)`, [b.email.toLowerCase(), req.ip, !!(u && ok && !u.locked)]);
    // Lock-out: same generic answer whether locked, unknown or wrong password (no account enumeration).
    if (!u || u.locked || !ok) {
      if (u && !u.locked && !ok) {
        const r = await one(db, `update users set failed_logins = failed_logins + 1,
                                   locked_until = case when failed_logins + 1 >= $2 then now() + make_interval(mins => $3) else locked_until end
                                 where id=$1 returning failed_logins`, [u.id, LOCK_AFTER_FAILURES, LOCK_MINUTES]);
        if (r.failed_logins >= LOCK_AFTER_FAILURES) {
          await q(db, `update users set failed_logins=0 where id=$1`, [u.id]);
          await audit(db, { userId: u.id, orgId: u.organization_id, ip: req.ip } as any, 'auth.locked', 'user', u.id);
        }
      }
      throw new HttpError(401, 'invalid_credentials', GENERIC);
    }
    await q(db, `update users set failed_logins=0, locked_until=null where id=$1`, [u.id]);
    if (u.mfa_enabled) {
      const token = await createSession(db, u.id, req.ip, req.headers['user-agent'], true);
      setCookie(reply, token, 600);
      return { ok: true, mfaRequired: true };
    }
    const token = await createSession(db, u.id, req.ip, req.headers['user-agent']);
    await audit(db, { userId: u.id, orgId: u.organization_id, ip: req.ip } as any, 'auth.login', 'user', u.id);
    setCookie(reply, token, SESSION_TTL_HOURS * 3600);
    return { ok: true, mfaRequired: false };
  });

  // Second step of login: the pending session is upgraded into a full one (new token — no fixation).
  app.post('/auth/mfa/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ code: z.string().min(6).max(20) }), req.body);
    const tok = req.cookies[SESSION_COOKIE];
    const s = await sessionFromToken(db, tok);
    if (!s || !s.mfaPending) throw new HttpError(401, 'unauthenticated');
    const how = await consumeSecondFactor(s.userId, b.code);
    if (!how) throw new HttpError(401, 'invalid_code', 'Неверный код');
    await revokeSession(db, tok!);
    const token = await createSession(db, s.userId, req.ip, req.headers['user-agent']);
    const u = await one(db, `select organization_id from users where id=$1`, [s.userId]);
    await audit(db, { userId: s.userId, orgId: u.organization_id, ip: req.ip } as any, 'auth.login', 'user', s.userId, { details: { mfa: how } });
    setCookie(reply, token, SESSION_TTL_HOURS * 3600);
    return { ok: true, usedRecoveryCode: how === 'recovery' };
  });

  app.post('/auth/logout', async (req, reply) => {
    const t = req.cookies[SESSION_COOKIE];
    if (t) await revokeSession(db, t);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    const u = await one(db, `select mfa_enabled, must_change_password, locale from users where id=$1`, [c.userId]);
    return {
      id: c.userId, name: c.name, roles: c.roles.map((r) => ({ code: r, name: ROLE_MATRIX[r]?.name ?? r })),
      permissions: [...c.perms], specialistId: c.specialistId, partnerId: c.partnerId, branchScope: c.branchScope,
      mfaEnabled: u.mfa_enabled, mfaSetupRequired: !!c.mfaSetupRequired, mustChangePassword: u.must_change_password, locale: u.locale,
    };
  });

  // ── MFA enrolment ──
  app.post('/auth/mfa/setup', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    const u = await one(db, `select email, mfa_enabled from users where id=$1`, [c.userId]);
    if (u.mfa_enabled) throw conflict('MFA уже включена');
    const secret = newTotpSecret();
    await q(db, `update users set totp_pending_secret=$2 where id=$1`, [c.userId, encrypt(secret)]);
    const label = encodeURIComponent(`TURA OS:${u.email}`);
    return { secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=TURA%20OS&algorithm=SHA1&digits=6&period=30` };
  });

  app.post('/auth/mfa/enable', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    const b = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
    const u = await one(db, `select totp_pending_secret from users where id=$1`, [c.userId]);
    if (!u.totp_pending_secret) throw badRequest('Сначала начните настройку MFA');
    if (!verifyTotp(decrypt(u.totp_pending_secret), b.code)) throw badRequest('Неверный код из приложения');
    const codes = Array.from({ length: 8 }, () => randomBytes(5).toString('hex'));
    await tx(async (t) => {
      await q(t, `update users set totp_secret=totp_pending_secret, totp_pending_secret=null, mfa_enabled=true where id=$1`, [c.userId]);
      await q(t, `delete from mfa_recovery_codes where user_id=$1`, [c.userId]);
      for (const code of codes) await q(t, `insert into mfa_recovery_codes(user_id, code_hash) values ($1,$2)`, [c.userId, sha256(code)]);
      await audit(t, c, 'auth.mfa.enable', 'user', c.userId);
    });
    // Recovery codes are shown exactly once.
    return { ok: true, recoveryCodes: codes.map((x) => `${x.slice(0, 5)}-${x.slice(5)}`) };
  });

  app.post('/auth/mfa/disable', async (req) => {
    const c = auth(req);
    const b = parse(z.object({ password: z.string().min(1), code: z.string().min(6).max(20) }), req.body);
    if (c.mfaRequiredByPolicy) throw conflict('Для вашей роли MFA обязательна');
    const u = await one(db, `select password_hash from users where id=$1`, [c.userId]);
    if (!(await verifyPassword(b.password, u.password_hash)) || !(await consumeSecondFactor(c.userId, b.code))) throw new HttpError(401, 'invalid_credentials', 'Неверный пароль или код');
    await q(db, `update users set mfa_enabled=false, totp_secret=null where id=$1`, [c.userId]);
    await q(db, `delete from mfa_recovery_codes where user_id=$1`, [c.userId]);
    await audit(db, c, 'auth.mfa.disable', 'user', c.userId);
    return { ok: true };
  });

  // ── Password change & admin-initiated recovery ──
  app.post('/auth/password', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    const b = parse(z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1).max(200) }), req.body);
    const u = await one(db, `select email, password_hash from users where id=$1`, [c.userId]);
    if (!(await verifyPassword(b.currentPassword, u.password_hash))) throw new HttpError(401, 'invalid_credentials', 'Неверный текущий пароль');
    const err = checkPassword(b.newPassword, u.email); if (err) throw badRequest(err);
    await q(db, `update users set password_hash=$2, password_changed_at=now(), must_change_password=false where id=$1`, [c.userId, await hashPassword(b.newPassword)]);
    await revokeAllUserSessions(db, c.userId, sessionIdOf(req.cookies[SESSION_COOKIE]!));
    await audit(db, c, 'auth.password.change', 'user', c.userId);
    return { ok: true };
  });

  /** Recovery without e-mail/SMS: an administrator issues a one-time token and hands it over in person; it is shown once. */
  app.post('/admin/users/:id/reset-token', async (req) => {
    const c = auth(req); requirePerm(c, 'users.manage');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ resetMfa: z.boolean().default(false) }), req.body);
    const u = await one(db, `select id from users where id=$1 and organization_id=$2`, [id, c.orgId]);
    if (!u) throw hidden('user');
    if (b.resetMfa && !c.roles.includes('owner')) throw conflict('Сбросить MFA может только владелец');
    if (id === c.userId) throw conflict('Нельзя выпустить токен восстановления для себя');
    const token = randomBytes(24).toString('base64url');
    await tx(async (t) => {
      await q(t, `update password_reset_tokens set used_at=now() where user_id=$1 and used_at is null`, [id]);
      await q(t, `insert into password_reset_tokens(id, user_id, created_by, expires_at) values ($1,$2,$3, now() + interval '24 hours')`, [sha256(token), id, c.userId]);
      if (b.resetMfa) { await q(t, `update users set mfa_enabled=false, totp_secret=null where id=$1`, [id]); await q(t, `delete from mfa_recovery_codes where user_id=$1`, [id]); }
      await revokeAllUserSessions(t, id);
      await audit(t, c, 'auth.reset_token.issue', 'user', id, { details: { resetMfa: b.resetMfa } });
    });
    return { token, expiresInHours: 24, note: 'Передайте токен лично. Он показывается один раз.' };
  });

  app.post('/auth/reset', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ token: z.string().min(20).max(100), newPassword: z.string().min(1).max(200) }), req.body);
    return tx(async (t) => {
      const r = await one(t, `select prt.user_id, u.email, u.organization_id from password_reset_tokens prt join users u on u.id=prt.user_id
                               where prt.id=$1 and prt.used_at is null and prt.expires_at > now() and u.is_active for update of prt`, [sha256(b.token)]);
      if (!r) throw badRequest('Токен недействителен или истёк');
      const err = checkPassword(b.newPassword, r.email); if (err) throw badRequest(err);
      await q(t, `update password_reset_tokens set used_at=now() where id=$1`, [sha256(b.token)]);
      await q(t, `update users set password_hash=$2, password_changed_at=now(), must_change_password=false, failed_logins=0, locked_until=null where id=$1`, [r.user_id, await hashPassword(b.newPassword)]);
      await revokeAllUserSessions(t, r.user_id);
      await audit(t, { userId: r.user_id, orgId: r.organization_id, ip: req.ip } as any, 'auth.password.reset', 'user', r.user_id);
      return { ok: true };
    });
  });

  // ── Active sessions ──
  app.get('/auth/sessions', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    const cur = sessionIdOf(req.cookies[SESSION_COOKIE]!);
    const rows = await q(db, `select id, created_at, last_seen_at, ip, user_agent from sessions_auth where user_id=$1 and revoked_at is null and expires_at > now() and not mfa_pending order by last_seen_at desc`, [c.userId]);
    return rows.map((r) => ({ id: r.id.slice(0, 16), createdAt: r.created_at, lastSeenAt: r.last_seen_at, ip: r.ip, userAgent: r.user_agent, current: r.id === cur }));
  });

  app.post('/auth/sessions/:id/revoke', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f]{16}$/.test(id)) throw hidden('session');
    const r = await q(db, `update sessions_auth set revoked_at=now() where user_id=$1 and left(id,16)=$2 and revoked_at is null returning id`, [c.userId, id]);
    if (!r.length) throw hidden('session');
    await audit(db, c, 'auth.session.revoke', 'session', id);
    return { ok: true };
  });

  app.post('/auth/sessions/revoke-others', async (req) => {
    const c = auth(req, { allowMfaSetup: true });
    await revokeAllUserSessions(db, c.userId, sessionIdOf(req.cookies[SESSION_COOKIE]!));
    await audit(db, c, 'auth.session.revoke_others', 'user', c.userId);
    return { ok: true };
  });
}
