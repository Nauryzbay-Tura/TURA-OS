import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, one } from '../db/index.js';
import { verifyPassword, createSession, revokeSession, SESSION_COOKIE } from '../core/auth.js';
import { audit } from '../core/audit.js';
import { HttpError } from '../core/errors.js';
import { auth, parse } from '../app.js';
import { ROLE_MATRIX } from '../core/rbac.js';

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', { config: { rateLimit: { max: Number(process.env.LOGIN_RATE_LIMIT ?? 10), timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ email: z.string().email(), password: z.string().min(1) }), req.body);
    const db = getPool();
    const u = await one(db, `select id, password_hash from users where lower(email)=lower($1) and is_active`, [b.email]);
    // Constant-ish path: always verify against something to reduce user enumeration by timing.
    const ok = u ? await verifyPassword(b.password, u.password_hash) : (await verifyPassword(b.password, 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86)), false);
    if (!u || !ok) throw new HttpError(401, 'invalid_credentials', 'Неверный email или пароль');
    const token = await createSession(db, u.id, req.ip, req.headers['user-agent']);
    await audit(db, { userId: u.id, ip: req.ip } as any, 'auth.login', 'user', u.id);
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'strict', path: '/', secure: process.env.NODE_ENV === 'production', maxAge: 12 * 3600,
    });
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    const t = req.cookies[SESSION_COOKIE];
    if (t) await revokeSession(getPool(), t);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const c = auth(req);
    return {
      id: c.userId, name: c.name, roles: c.roles.map((r) => ({ code: r, name: ROLE_MATRIX[r]?.name ?? r })),
      permissions: [...c.perms], specialistId: c.specialistId, partnerId: c.partnerId, branchScope: c.branchScope,
    };
  });
}
