import Fastify, { FastifyInstance, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fstatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { getPool } from './db/index.js';
import { HttpError, forbidden } from './core/errors.js';
import { loadCtx, Ctx } from './core/rbac.js';
import { userIdFromToken, SESSION_COOKIE } from './core/auth.js';
import { authRoutes } from './modules/auth.js';
import { crmRoutes } from './modules/crm.js';
import { clinicalRoutes } from './modules/clinical.js';
import { marketplaceRoutes } from './modules/marketplace/routes.js';
import { financeRoutes } from './modules/finance.js';
import { familyRoutes } from './modules/family.js';
import { adminRoutes } from './modules/admin.js';
import { connectRoutes } from './modules/connect.js';
import { analyticsRoutes, analyticsExtraRoutes } from './modules/analytics.js';
import { dispatchRoutes } from './modules/dispatch/routes.js';
import { mapRoutes, tileOrigin } from './modules/dispatch/map.js';
import { specialistRoutes } from './modules/specialists.js';
import { documentRoutes } from './modules/documents.js';
import { proRoutes } from './modules/pro.js';
import { retentionRoutes } from './modules/retention.js';
import { qualityRoutes } from './modules/quality.js';
import { connectCrmRoutes } from './modules/connect-crm.js';
import { partnerUnitRoutes } from './modules/partner-units.js';

declare module 'fastify' {
  interface FastifyRequest { ctx: Ctx | null }
}

/** Get the authenticated context or throw 401. */
export function auth(req: FastifyRequest, opts: { allowMfaSetup?: boolean } = {}): Ctx {
  if (!req.ctx) throw new HttpError(401, 'unauthenticated');
  // Privileged users without MFA (when policy requires it) can only reach the enrolment endpoints.
  if (req.ctx.mfaSetupRequired && !opts.allowMfaSetup) throw new HttpError(403, 'mfa_setup_required', 'Для вашей роли нужно включить двухфакторную аутентификацию');
  return req.ctx;
}

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data ?? {});
}

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 1_000_000 });
  await app.register(helmet, {
    contentSecurityPolicy: { useDefaults: false, directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:', ...tileOrigin()],
      fontSrc: ["'self'"], connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"],
    } },
    hsts: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false',
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });

  app.decorateRequest('ctx', null);
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    // CSRF: state-changing requests from the browser must carry the custom header (cannot be sent cross-site
    // without CORS preflight, and we do not enable CORS). Session cookie is also SameSite=Strict.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.url.startsWith('/api/v1/public/')) {
      if (req.headers['x-tura-csrf'] !== '1') throw forbidden('missing csrf header');
    }
    const uid = await userIdFromToken(getPool(), req.cookies[SESSION_COOKIE]);
    if (uid) {
      req.ctx = await loadCtx(getPool(), uid);
      if (req.ctx) req.ctx.ip = req.ip;
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'validation', details: err.issues });
    const anyErr = err as any;
    if (anyErr.code === '23505') return reply.status(409).send({ error: 'conflict', message: 'duplicate', constraint: anyErr.constraint });
    // A-04: malformed ids must not produce 500 (and must not reveal anything) → 404
    if (anyErr.code === '22P02') return reply.status(404).send({ error: 'not_found' });
    if (anyErr.code === '23503') return reply.status(400).send({ error: 'bad_reference', message: 'referenced record does not exist' });
    if (anyErr.code === '23514') return reply.status(400).send({ error: 'constraint', message: anyErr.constraint });
    // A-09: immutability guards raised by DB triggers
    if (anyErr.code === 'P0001') return reply.status(409).send({ error: 'immutable', message: anyErr.message });
    if (anyErr.statusCode === 429) return reply.status(429).send({ error: 'rate_limited' });
    if (anyErr.statusCode && anyErr.statusCode < 500) return reply.status(anyErr.statusCode).send({ error: 'bad_request', message: anyErr.message });
    app.log.error(err); if (process.env.TURA_DEBUG_ERRORS) console.error(err);
    return reply.status(500).send({ error: 'internal' });
  });

  app.get('/api/v1/health', async () => ({ ok: true, service: 'tura-os-api', version: '0.2.0' }));
  app.get('/api/health', async () => ({ ok: true, service: 'tura-os-api', version: '0.2.0' }));

  await app.register(authRoutes, { prefix: '/api/v1' });
  await app.register(crmRoutes, { prefix: '/api/v1' });
  await app.register(clinicalRoutes, { prefix: '/api/v1' });
  await app.register(marketplaceRoutes, { prefix: '/api/v1' });
  await app.register(financeRoutes, { prefix: '/api/v1' });
  await app.register(familyRoutes, { prefix: '/api/v1' });
  await app.register(adminRoutes, { prefix: '/api/v1' });
  await app.register(connectRoutes, { prefix: '/api/v1' });
  await app.register(analyticsRoutes, { prefix: '/api/v1' });
  await app.register(analyticsExtraRoutes, { prefix: '/api/v1' });
  await app.register(dispatchRoutes, { prefix: '/api/v1' });
  await app.register(mapRoutes, { prefix: '/api/v1' });
  await app.register(specialistRoutes, { prefix: '/api/v1' });
  await app.register(documentRoutes, { prefix: '/api/v1' });
  await app.register(proRoutes, { prefix: '/api/v1' });
  await app.register(retentionRoutes, { prefix: '/api/v1' });
  await app.register(qualityRoutes, { prefix: '/api/v1' });
  await app.register(connectCrmRoutes, { prefix: '/api/v1' });
  await app.register(partnerUnitRoutes, { prefix: '/api/v1' });

  // Serve built web app (apps/web/dist) when present — single origin, no CORS needed.
  const webDist = join(dirname(fileURLToPath(import.meta.url)), '../../../apps/web/dist');
  if (existsSync(webDist)) {
    await app.register(fstatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
