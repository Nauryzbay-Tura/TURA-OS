import { enc } from './fieldcrypt.js';
import { Db, q } from '../db/index.js';
import type { Ctx } from './rbac.js';

export async function audit(db: Db, ctx: Ctx | null, action: string, entity: string, entityId: string | null,
  opts: { patientId?: string | null; details?: Record<string, unknown>; orgId?: string } = {}) {
  await q(db,
    `insert into audit_log(actor_id, action, entity, entity_id, patient_id, details, ip, organization_id) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [ctx?.userId ?? null, action, entity, entityId, opts.patientId ?? null, JSON.stringify(opts.details ?? {}), ctx?.ip ?? null, opts.orgId ?? ctx?.orgId ?? null]);
}

export async function notify(db: Db, userId: string, kind: string, title: string, body?: string, link?: string) {
  await q(db, `insert into notifications(user_id, kind, title, body, link) values ($1,$2,$3,$4,$5)`,
    [userId, kind, title, enc(body ?? null), link ?? null]);
}
