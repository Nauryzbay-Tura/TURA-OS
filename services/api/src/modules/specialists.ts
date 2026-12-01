import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getPool, q, one, tx, Db } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, Ctx, has } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { hidden, conflict, badRequest, forbidden } from '../core/errors.js';

/** Local file storage (dev / single-node). Replace with S3-compatible storage in production (same key scheme). */
export const STORAGE_DIR = resolve(process.env.STORAGE_DIR ?? './storage');
const ALLOWED = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['application/pdf', 'pdf']]);
const MAX_BYTES = 5 * 1024 * 1024;

function storeFile(base64: string, mime: string): { key: string; size: number } {
  if (!ALLOWED.has(mime)) throw badRequest('Допустимы JPG, PNG, PDF');
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length || buf.length > MAX_BYTES) throw badRequest('Файл пустой или больше 5 МБ');
  // magic-byte check (do not trust the declared type)
  const sig = buf.subarray(0, 4).toString('hex');
  const ok = (mime === 'image/png' && sig === '89504e47') || (mime === 'image/jpeg' && sig.startsWith('ffd8ff')) || (mime === 'application/pdf' && buf.subarray(0, 4).toString() === '%PDF');
  if (!ok) throw badRequest('Содержимое файла не соответствует типу');
  const key = `specialists/${randomUUID()}.${ALLOWED.get(mime)}`;
  mkdirSync(join(STORAGE_DIR, 'specialists'), { recursive: true });
  writeFileSync(join(STORAGE_DIR, key), buf, { mode: 0o600 });
  return { key, size: buf.length };
}

const canVerify = (c: Ctx) => has(c, 'specialist.verify');

async function specialistInOrg(db: Db, c: Ctx, id: string) {
  const s = await one(db, `select sp.*, u.full_name, u.email, u.phone, b.name as branch_name from specialists sp join users u on u.id=sp.user_id join branches b on b.id=sp.branch_id
                            where sp.id=$1 and u.organization_id=$2`, [id, c.orgId]);
  if (!s) throw hidden('specialist');
  const self = c.specialistId === id;
  if (!self && !has(c, 'assignment.manage') && !has(c, 'assignment.confirm') && !canVerify(c) && !has(c, 'users.manage')) throw hidden('specialist');
  return { s, self };
}

export async function specialistRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/specialists/:id/profile', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const { s } = await specialistInOrg(db, c, id);
    const [competencies, documents, history, hours] = await Promise.all([
      q(db, `select sc.*, co.name, u.full_name as verified_by_name,
                    case when sc.verified_at is null then 'pending' when sc.valid_until < current_date then 'expired'
                         when sc.valid_until < current_date + 30 then 'expiring' else 'valid' end as state
               from specialist_competencies sc join competencies co on co.code=sc.competency_code left join users u on u.id=sc.verified_by
              where specialist_id=$1 order by co.name`, [id]),
      q(db, `select d.id, d.kind, d.title, d.issuer, d.issued_on, d.valid_until, d.mime, d.size_bytes, d.verified_at, u.full_name as verified_by_name,
                    case when d.valid_until is null then 'valid' when d.valid_until < current_date then 'expired' when d.valid_until < current_date + 30 then 'expiring' else 'valid' end as state
               from specialist_documents d left join users u on u.id=d.verified_by where specialist_id=$1 order by d.created_at desc`, [id]),
      q(db, `select h.*, u.full_name as decided_by_name from specialist_clearance_history h join users u on u.id=h.decided_by where specialist_id=$1 order by at desc`, [id]),
      q(db, `select weekday, start_time::text as start, end_time::text as end from specialist_working_hours where specialist_id=$1 order by weekday, start_time`, [id]),
    ]);
    const { email, phone, ...pub } = s;
    return { ...pub, contact: { email, phone }, competencies, documents, clearanceHistory: history, workingHours: hours,
      catalog: await q(db, `select code, name from competencies order by name`) };
  });

  // Self-service profile fields (no clinical clearance here)
  app.put('/specialists/:id/profile', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const { self } = await specialistInOrg(db, c, id);
    if (!self && !has(c, 'users.manage') && !has(c, 'assignment.confirm')) throw forbidden();
    const b = parse(z.object({ education: z.string().max(2000).optional(), experienceYears: z.number().int().min(0).max(70).optional(), bio: z.string().max(2000).optional(),
      languages: z.array(z.enum(['ru', 'kk', 'en'])).min(1).optional(), districts: z.array(z.string().min(1).max(80)).max(20).optional(),
      maxActiveCourses: z.number().int().min(0).max(20).optional() }), req.body);
    if (b.maxActiveCourses !== undefined && self && !has(c, 'assignment.confirm')) throw forbidden('Лимит курсов устанавливает координатор');
    await q(db, `update specialists set education=coalesce($2,education), experience_years=coalesce($3,experience_years), bio=coalesce($4,bio),
                 languages=coalesce($5,languages), districts=coalesce($6,districts), max_active_courses=coalesce($7,max_active_courses) where id=$1`,
      [id, b.education ?? null, b.experienceYears ?? null, b.bio ?? null, b.languages ?? null, b.districts ?? null, b.maxActiveCourses ?? null]);
    await audit(db, c, 'specialist.profile.update', 'specialist', id, { details: { fields: Object.keys(b) } });
    return { ok: true };
  });

  app.post('/specialists/:id/documents', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const { self } = await specialistInOrg(db, c, id);
    if (!self && !has(c, 'users.manage') && !canVerify(c)) throw forbidden();
    const b = parse(z.object({ kind: z.enum(['photo', 'diploma', 'certificate', 'license', 'training', 'other']), title: z.string().min(1).max(200), issuer: z.string().max(200).optional(),
      issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      file: z.object({ base64: z.string().max(8 * 1024 * 1024), mime: z.string() }).optional() }), req.body);
    const f = b.file ? storeFile(b.file.base64, b.file.mime) : null;
    if (b.kind === 'photo' && (!f || !b.file!.mime.startsWith('image/'))) throw badRequest('Для фото нужен файл JPG или PNG');
    const r = await one(db, `insert into specialist_documents(specialist_id, kind, title, issuer, issued_on, valid_until, storage_key, mime, size_bytes, uploaded_by)
                             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id, kind, title, valid_until`,
      [id, b.kind, b.title, b.issuer ?? null, b.issuedOn ?? null, b.validUntil ?? null, f?.key ?? null, b.file?.mime ?? null, f?.size ?? null, c.userId]);
    if (b.kind === 'photo') await q(db, `update specialists set photo_document_id=$2 where id=$1`, [id, r.id]);
    await audit(db, c, 'specialist.document.upload', 'specialist_document', r.id, { details: { kind: b.kind } });
    reply.status(201); return r;
  });

  app.get('/specialists/documents/:docId/file', async (req, reply) => {
    const c = auth(req);
    const { docId } = req.params as { docId: string };
    const d = await one(db, `select * from specialist_documents where id=$1`, [docId]);
    if (!d || !d.storage_key) throw hidden('document');
    await specialistInOrg(db, c, d.specialist_id);
    const path = join(STORAGE_DIR, d.storage_key);
    if (!path.startsWith(STORAGE_DIR) || !existsSync(path)) throw hidden('document');
    reply.header('content-type', d.mime).header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff');
    return reply.send(readFileSync(path));
  });

  app.post('/specialists/documents/:docId/verify', async (req) => {
    const c = auth(req); requirePerm(c, 'specialist.verify');
    const { docId } = req.params as { docId: string };
    const d = await one(db, `select d.* from specialist_documents d join specialists sp on sp.id=d.specialist_id join users u on u.id=sp.user_id where d.id=$1 and u.organization_id=$2`, [docId, c.orgId]);
    if (!d) throw hidden('document');
    await q(db, `update specialist_documents set verified_by=$2, verified_at=now() where id=$1`, [docId, c.userId]);
    await audit(db, c, 'specialist.document.verify', 'specialist_document', docId);
    return { ok: true };
  });

  // Specialist requests a competency; medical director confirms (with validity). Viewing materials never grants clearance.
  app.post('/specialists/:id/competencies/request', async (req, reply) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const { self } = await specialistInOrg(db, c, id);
    if (!self && !has(c, 'users.manage')) throw forbidden();
    const b = parse(z.object({ code: z.string(), note: z.string().max(500).optional() }), req.body);
    if (!(await one(db, `select 1 from competencies where code=$1`, [b.code]))) throw badRequest('unknown competency');
    const r = await q(db, `insert into specialist_competencies(specialist_id, competency_code, requested_at, note) values ($1,$2,now(),$3)
                           on conflict (specialist_id, competency_code) do nothing returning competency_code`, [id, b.code, b.note ?? null]);
    if (!r.length) throw conflict('Компетенция уже есть или запрошена');
    for (const u of await q(db, `select distinct ur.user_id from user_roles ur join users u on u.id=ur.user_id where u.organization_id=$1 and ur.role_code='medical_director' and ur.revoked_at is null`, [c.orgId]))
      await notify(db, u.user_id, 'competency_request', 'Запрос подтверждения компетенции', b.code);
    await audit(db, c, 'specialist.competency.request', 'specialist', id, { details: b });
    reply.status(201); return { ok: true };
  });

  app.post('/specialists/:id/competencies/verify', async (req) => {
    const c = auth(req); requirePerm(c, 'specialist.verify');
    const { id } = req.params as { id: string };
    await specialistInOrg(db, c, id);
    const b = parse(z.object({ code: z.string(), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().max(500).optional() }), req.body);
    if (!(await one(db, `select 1 from competencies where code=$1`, [b.code]))) throw badRequest('unknown competency');
    await q(db, `insert into specialist_competencies(specialist_id, competency_code, verified_by, verified_at, valid_until, note) values ($1,$2,$3,now(),$4,$5)
                 on conflict (specialist_id, competency_code) do update set verified_by=excluded.verified_by, verified_at=now(), valid_until=excluded.valid_until, note=coalesce(excluded.note, specialist_competencies.note)`,
      [id, b.code, c.userId, b.validUntil ?? null, b.note ?? null]);
    await audit(db, c, 'specialist.competency.verify', 'specialist', id, { details: b });
    return { ok: true };
  });

  app.post('/specialists/:id/competencies/revoke', async (req) => {
    const c = auth(req); requirePerm(c, 'specialist.verify');
    const { id } = req.params as { id: string };
    await specialistInOrg(db, c, id);
    const b = parse(z.object({ code: z.string(), reason: z.string().min(3) }), req.body);
    const r = await q(db, `delete from specialist_competencies where specialist_id=$1 and competency_code=$2 returning competency_code`, [id, b.code]);
    if (!r.length) throw hidden('competency');
    await audit(db, c, 'specialist.competency.revoke', 'specialist', id, { details: b });
    return { ok: true };
  });

  // TURA internal level & risk clearance — explicit decision with reason, kept in history.
  app.post('/specialists/:id/clearance', async (req) => {
    const c = auth(req); requirePerm(c, 'specialist.verify');
    const { id } = req.params as { id: string };
    const { s } = await specialistInOrg(db, c, id);
    const b = parse(z.object({ level: z.enum(['associate', 'practitioner', 'advanced', 'clinical_lead', 'medical_director']), maxRiskLevel: z.number().int().min(1).max(3), reason: z.string().min(5).max(1000) }), req.body);
    await tx(async (t) => {
      await q(t, `update specialists set tura_level=$2, max_risk_level=$3 where id=$1`, [id, b.level, b.maxRiskLevel]);
      await q(t, `insert into specialist_clearance_history(specialist_id, from_level, to_level, from_max_risk, to_max_risk, reason, decided_by) values ($1,$2,$3,$4,$5,$6,$7)`,
        [id, s.tura_level, b.level, s.max_risk_level, b.maxRiskLevel, b.reason, c.userId]);
      await audit(t, c, 'specialist.clearance', 'specialist', id, { details: b });
    });
    return { ok: true };
  });

  app.get('/specialists/expiring', async (req) => {
    const c = auth(req); requirePerm(c, 'specialist.verify', 'assignment.confirm');
    return q(db, `select 'document' as what, d.title as name, d.valid_until, u.full_name as specialist_name, sp.id as specialist_id
                    from specialist_documents d join specialists sp on sp.id=d.specialist_id join users u on u.id=sp.user_id
                   where u.organization_id=$1 and d.valid_until is not null and d.valid_until < current_date + 30
                  union all
                  select 'competency', co.name, sc.valid_until, u.full_name, sp.id
                    from specialist_competencies sc join competencies co on co.code=sc.competency_code join specialists sp on sp.id=sc.specialist_id join users u on u.id=sp.user_id
                   where u.organization_id=$1 and sc.valid_until is not null and sc.valid_until < current_date + 30
                  order by valid_until`, [c.orgId]);
  });
}
