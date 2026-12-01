import type { FastifyReply, FastifyRequest } from 'fastify';
import { Db, one, q, getPool } from '../db/index.js';
import { badRequest, conflict } from './errors.js';
import type { Ctx } from './rbac.js';

/** A-03: any user id supplied by a client must belong to the caller's organisation. */
export async function assertOrgUser(db: Db, ctx: Ctx, userId: string | null | undefined, label = 'user') {
  if (!userId) return;
  const u = await one(db, `select 1 from users where id=$1 and organization_id=$2 and is_active`, [userId, ctx.orgId]);
  if (!u) throw badRequest(`${label} not found`);
}

export async function assertOrgBranch(db: Db, ctx: Ctx, branchId: string | null | undefined) {
  if (!branchId) return;
  const b = await one(db, `select 1 from branches where id=$1 and organization_id=$2`, [branchId, ctx.orgId]);
  if (!b) throw badRequest('branch not found');
}

/** A-05: per-organisation, per-year invoice counter, row-locked in the caller's transaction. */
export async function nextInvoiceNumber(db: Db, orgId: string): Promise<string> {
  const y = new Date().getFullYear();
  const r = await one<{ last_value: number }>(db,
    `insert into invoice_counters(organization_id, year, last_value) values ($1,$2,1)
     on conflict (organization_id, year) do update set last_value = invoice_counters.last_value + 1 returning last_value`, [orgId, y]);
  return `TURA-${y}-${String(r!.last_value).padStart(5, '0')}`;
}

/**
 * A-08: Idempotency-Key support for POSTs that create money/clinical objects.
 * A placeholder row is claimed first, so a concurrent duplicate gets 409 instead of creating a second object.
 */
export async function idempotent<T>(req: FastifyRequest, reply: FastifyReply, ctx: Ctx, fn: () => Promise<T>, okStatus = 201): Promise<T> {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !key) { reply.status(okStatus); return fn(); }
  if (key.length > 100) throw badRequest('idempotency key too long');
  const db = getPool();
  const route = `${req.method} ${req.routeOptions.url}`;
  const claimed = await q(db, `insert into idempotency_keys(key, user_id, route, status, response) values ($1,$2,$3,0,'null'::jsonb)
                               on conflict (user_id, key) do nothing returning key`, [key, ctx.userId, route]);
  if (!claimed.length) {
    const prev = await one(db, `select route, status, response from idempotency_keys where user_id=$1 and key=$2`, [ctx.userId, key]);
    if (prev.route !== route) throw conflict('idempotency key reused for another operation');
    if (prev.status === 0) throw conflict('request with this idempotency key is in progress');
    reply.status(prev.status).header('idempotent-replay', 'true');
    return prev.response as T;
  }
  try {
    const out = await fn();
    await q(db, `update idempotency_keys set status=$3, response=$4 where user_id=$1 and key=$2`, [ctx.userId, key, okStatus, JSON.stringify(out)]);
    reply.status(okStatus);
    return out;
  } catch (e) {
    await q(db, `delete from idempotency_keys where user_id=$1 and key=$2`, [ctx.userId, key]);
    throw e;
  }
}
