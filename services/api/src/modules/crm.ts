import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { getPool, q, one, tx, Db } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, branchFilter, Ctx, has } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { hidden, conflict, badRequest } from '../core/errors.js';
import { assertOrgUser, idempotent } from '../core/guards.js';

export const STAGES: [string, string][] = [
  ['new', 'Новая заявка'], ['awaiting_contact', 'Ожидает контакта'], ['qualification', 'Квалификация'],
  ['fit_for_consultation', 'Подходит для консультации'], ['consultation_scheduled', 'Консультация назначена'],
  ['consultation_done', 'Консультация проведена'], ['course_offered', 'Предложен курс'], ['awaiting_decision', 'Ожидается решение'],
  ['awaiting_payment', 'Ожидается оплата'], ['paid', 'Оплачено'], ['specialist_matching', 'Подбор специалиста'],
  ['course_active', 'Курс активен'], ['reassessment', 'Функциональная переоценка'], ['course_completed', 'Курс завершён'],
  ['next_course_recommended', 'Рекомендован следующий курс'], ['repeat_course', 'Повторный курс'],
  ['long_term', 'Долгосрочное сопровождение'], ['postponed', 'Отложено'], ['lost', 'Отказ'], ['archive', 'Архив'],
];

export const normalizePhone = (p?: string | null) => {
  if (!p) return null;
  let d = p.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return d || null;
};

/** Move a lead to a stage with history. System transitions pass ctx of the acting user. */
export async function moveLead(db: Db, ctx: Ctx, leadId: string, to: string, comment?: string) {
  const l = await one(db, `select stage_code from leads where id=$1`, [leadId]);
  if (!l || l.stage_code === to) return;
  await q(db, `update leads set stage_code=$2, updated_at=now() where id=$1`, [leadId, to]);
  await q(db, `insert into lead_stage_history(lead_id, from_stage, to_stage, changed_by, comment) values ($1,$2,$3,$4,$5)`,
    [leadId, l.stage_code, to, ctx.userId, comment ?? null]);
}

async function getScopedLead(db: Db, ctx: Ctx, id: string) {
  const [bf, bp] = branchFilter(ctx, 'branch_id', 3);
  const l = await one(db, `select * from leads where id=$1 and organization_id=$2 and ${bf}`, [id, ctx.orgId, ...bp]);
  if (!l) throw hidden('lead');
  return l;
}

const LeadIn = z.object({
  contactName: z.string().min(1).max(200),
  phone: z.string().max(40).optional(),
  city: z.string().max(80).optional(),
  district: z.string().max(80).optional(),
  sourceCode: z.string().optional(),
  partnerCode: z.string().optional(),
  utm: z.record(z.string(), z.string()).optional(),
  preliminaryInfo: z.string().max(4000).optional(),
  branchId: z.string().uuid().optional(),
  force: z.boolean().optional(),
});

export async function createLead(db: Db, ctx: Ctx | null, orgId: string, b: z.infer<typeof LeadIn>, branchId: string) {
  const phoneN = normalizePhone(b.phone);
  if (phoneN && !b.force) {
    const dup = await one(db, `select id, contact_name, stage_code from leads where organization_id=$1 and phone_normalized=$2 and merged_into_id is null`, [orgId, phoneN]);
    if (dup) throw conflict('Найдена заявка с тем же телефоном', { duplicateLeadId: dup.id, contactName: dup.contact_name, stage: dup.stage_code });
  }
  const src = b.sourceCode ? await one(db, `select id from lead_sources where organization_id=$1 and code=$2`, [orgId, b.sourceCode]) : null;
  const partner = b.partnerCode ? await one(db, `select id from partners where referral_code=$1 and organization_id=$2`, [b.partnerCode, orgId]) : null;
  if (b.partnerCode && !partner) throw badRequest('unknown partner code');
  const lead = await one(db,
    `insert into leads(organization_id, branch_id, contact_name, phone, phone_normalized, city, district, source_id, partner_id, utm, preliminary_info, manager_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) returning *`,
    [orgId, branchId, b.contactName, b.phone ?? null, phoneN, b.city ?? null, b.district ?? null, src?.id ?? null, partner?.id ?? null,
      JSON.stringify(b.utm ?? {}), enc(b.preliminaryInfo ?? null), ctx?.userId ?? null]);
  await q(db, `insert into lead_stage_history(lead_id, to_stage, changed_by) values ($1,'new',$2)`, [lead.id, ctx?.userId ?? null]);
  if (partner) await q(db, `insert into referrals(partner_id, lead_id, channel) values ($1,$2,$3)`, [partner.id, lead.id, b.utm?.channel ?? 'link']);
  await audit(db, ctx, 'lead.create', 'lead', lead.id, { orgId });
  return lead;
}

export async function crmRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/crm/stages', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.read');
    return q(db, `select code, name, position, is_terminal from pipeline_stages where organization_id=$1 order by position`, [c.orgId]);
  });

  app.get('/crm/sources', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.read', 'analytics.marketing');
    return q(db, `select id, code, name, kind from lead_sources where organization_id=$1 order by name`, [c.orgId]);
  });

  app.get('/crm/leads', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.read');
    const qs = parse(z.object({ stage: z.string().optional(), search: z.string().optional() }), req.query);
    const [bf, bp] = branchFilter(c, 'l.branch_id', 2);
    const params: unknown[] = [c.orgId, ...bp];
    let extra = '';
    if (qs.stage) { params.push(qs.stage); extra += ` and l.stage_code = $${params.length}`; }
    if (qs.search) { params.push(`%${qs.search}%`); extra += ` and (l.contact_name ilike $${params.length} or l.phone ilike $${params.length})`; }
    return q(db, `select l.id, l.contact_name, l.phone, l.city, l.district, l.stage_code, l.next_contact_at, l.created_at, l.patient_id,
                         s.name as source_name, p.name as partner_name, u.full_name as manager_name
                    from leads l left join lead_sources s on s.id=l.source_id left join partners p on p.id=l.partner_id
                    left join users u on u.id=l.manager_id
                   where l.organization_id=$1 and l.merged_into_id is null and ${bf} ${extra}
                   order by l.created_at desc limit 500`, params);
  });

  app.post('/crm/leads', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'lead.write');
    const b = parse(LeadIn, req.body);
    const branchId = b.branchId ?? (c.branchScope?.[0] ?? (await one(db, `select id from branches where organization_id=$1 order by created_at limit 1`, [c.orgId]))!.id);
    if (c.branchScope && !c.branchScope.includes(branchId)) throw hidden('branch');
    return idempotent(req, reply, c, () => tx((t) => createLead(t, c, c.orgId, b, branchId)));
  });

  app.get('/crm/leads/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.read');
    const { id } = req.params as { id: string };
    const l = await getScopedLead(db, c, id);
    const [history, comms, tasks, referral, consultations] = await Promise.all([
      q(db, `select h.*, u.full_name as by_name from lead_stage_history h left join users u on u.id=h.changed_by where lead_id=$1 order by changed_at`, [id]),
      q(db, `select * from communications where lead_id=$1 order by created_at desc`, [id]),
      q(db, `select * from tasks where lead_id=$1 order by due_at nulls last`, [id]),
      one(db, `select r.*, p.name as partner_name, p.category from referrals r join partners p on p.id=r.partner_id where r.lead_id=$1`, [id]),
      q(db, `select co.*, u.full_name as physician_name from consultations co join users u on u.id=co.physician_id where lead_id=$1 order by scheduled_at`, [id]),
    ]);
    return { ...l, history, communications: comms, tasks, referral, consultations };
  });

  app.patch('/crm/leads/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.write');
    const { id } = req.params as { id: string };
    await getScopedLead(db, c, id);
    const b = parse(z.object({ nextContactAt: z.string().datetime().nullable().optional(), managerId: z.string().uuid().optional(), preliminaryInfo: z.string().max(4000).optional(), district: z.string().optional() }), req.body);
    await assertOrgUser(db, c, b.managerId, 'manager');
    await q(db, `update leads set next_contact_at=coalesce($2, next_contact_at), manager_id=coalesce($3, manager_id),
                 preliminary_info=coalesce($4, preliminary_info), district=coalesce($5, district), updated_at=now() where id=$1`,
      [id, b.nextContactAt ?? null, b.managerId ?? null, b.preliminaryInfo ?? null, b.district ?? null]);
    await audit(db, c, 'lead.update', 'lead', id);
    return { ok: true };
  });

  app.patch('/crm/leads/:id/stage', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ to: z.string(), comment: z.string().max(1000).optional(), lostReason: z.string().max(500).optional() }), req.body);
    await getScopedLead(db, c, id);
    const st = await one(db, `select code from pipeline_stages where organization_id=$1 and code=$2`, [c.orgId, b.to]);
    if (!st) throw badRequest('unknown stage');
    if (b.to === 'lost' && !b.lostReason) throw badRequest('Укажите причину отказа');
    await tx(async (t) => {
      await moveLead(t, c, id, b.to, b.comment);
      if (b.lostReason) await q(t, `update leads set lost_reason=$2 where id=$1`, [id, b.lostReason]);
      await audit(t, c, 'lead.stage', 'lead', id, { details: { to: b.to } });
    });
    return { ok: true };
  });

  app.post('/crm/leads/:id/merge', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ intoId: z.string().uuid() }), req.body);
    if (b.intoId === id) throw badRequest('cannot merge into itself');
    await getScopedLead(db, c, id); await getScopedLead(db, c, b.intoId);
    await tx(async (t) => {
      // History is preserved: communications/tasks re-pointed, the merged lead stays as a tombstone.
      await q(t, `update communications set lead_id=$2 where lead_id=$1`, [id, b.intoId]);
      await q(t, `update tasks set lead_id=$2 where lead_id=$1`, [id, b.intoId]);
      await q(t, `update referrals set lead_id=$2 where lead_id=$1`, [id, b.intoId]);
      await q(t, `update leads set merged_into_id=$2, stage_code='archive', updated_at=now() where id=$1`, [id, b.intoId]);
      await q(t, `insert into lead_stage_history(lead_id, to_stage, changed_by, comment) values ($1,'archive',$2,$3)`, [id, c.userId, `merged into ${b.intoId}`]);
      await audit(t, c, 'lead.merge', 'lead', id, { details: { into: b.intoId } });
    });
    return { ok: true };
  });

  app.post('/crm/leads/:id/communications', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'lead.write');
    const { id } = req.params as { id: string };
    await getScopedLead(db, c, id);
    const b = parse(z.object({ channel: z.enum(['phone', 'whatsapp', 'instagram', 'email', 'visit', 'other']), direction: z.enum(['in', 'out']), summary: z.string().min(1).max(4000) }), req.body);
    const r = await one(db, `insert into communications(lead_id, channel, direction, summary, author_id) values ($1,$2,$3,$4,$5) returning *`, [id, b.channel, b.direction, enc(b.summary), c.userId]);
    reply.status(201); return r;
  });

  app.post('/crm/tasks', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'lead.write', 'clinical.write');
    const b = parse(z.object({ title: z.string().min(1).max(300), leadId: z.string().uuid().optional(), assigneeId: z.string().uuid().optional(), dueAt: z.string().datetime().optional() }), req.body);
    if (b.leadId) await getScopedLead(db, c, b.leadId);
    await assertOrgUser(db, c, b.assigneeId, 'assignee');
    const r = await one(db, `insert into tasks(organization_id, title, lead_id, assignee_id, due_at, created_by) values ($1,$2,$3,$4,$5,$6) returning *`,
      [c.orgId, b.title, b.leadId ?? null, b.assigneeId ?? c.userId, b.dueAt ?? null, c.userId]);
    if (b.assigneeId && b.assigneeId !== c.userId) await notify(db, b.assigneeId, 'task', `Новая задача: ${b.title}`);
    reply.status(201); return r;
  });

  app.get('/crm/tasks', async (req) => {
    const c = auth(req);
    return q(db, `select t.*, l.contact_name from tasks t left join leads l on l.id=t.lead_id where t.assignee_id=$1 and t.done_at is null order by t.due_at nulls last`, [c.userId]);
  });

  app.post('/crm/tasks/:id/done', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const r = await q(db, `update tasks set done_at=now() where id=$1 and (assignee_id=$2 or created_by=$2) returning id`, [id, c.userId]);
    if (!r.length) throw hidden('task');
    return { ok: true };
  });

  // Step 3: schedule consultation
  app.post('/crm/leads/:id/consultations', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'lead.write');
    const { id } = req.params as { id: string };
    await getScopedLead(db, c, id);
    const b = parse(z.object({ physicianId: z.string().uuid(), scheduledAt: z.string().datetime() }), req.body);
    const ph = await one(db, `select u.id from users u join user_roles r on r.user_id=u.id and r.revoked_at is null
                              where u.id=$1 and u.organization_id=$2 and r.role_code in ('physician','medical_director')`, [b.physicianId, c.orgId]);
    if (!ph) throw badRequest('physician not found');
    const svc = await one(db, `select price_minor from services where organization_id=$1 and kind='consultation' and is_active order by code limit 1`, [c.orgId]);
    const r = await tx(async (t) => {
      const co = await one(t, `insert into consultations(lead_id, physician_id, scheduled_at, price_minor, created_by) values ($1,$2,$3,$4,$5) returning *`,
        [id, b.physicianId, b.scheduledAt, svc?.price_minor ?? 0, c.userId]);
      await moveLead(t, c, id, 'consultation_scheduled');
      await notify(t, b.physicianId, 'consultation', 'Назначена консультация', new Date(b.scheduledAt).toISOString());
      await audit(t, c, 'consultation.create', 'consultation', co.id);
      return co;
    });
    reply.status(201); return r;
  });

  // Step 4: create patient card from lead
  app.post('/crm/leads/:id/patient', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'patient.write');
    const { id } = req.params as { id: string };
    const l0 = await getScopedLead(db, c, id);
    const b = parse(z.object({ fullName: z.string().min(1).max(200), birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), phone: z.string().optional(), district: z.string().optional(), preferredLanguage: z.enum(['ru', 'kk', 'en']).optional() }), req.body);
    const p = await tx(async (t) => {
      const l = await one(t, `select * from leads where id=$1 for update`, [l0.id]);
      if (l.patient_id) throw conflict('patient already linked', { patientId: l.patient_id });
      const p = await one(t, `insert into patients(organization_id, branch_id, full_name, birth_date, phone, city, district, preferred_language, created_by)
                             values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
        [c.orgId, l.branch_id, b.fullName, b.birthDate ?? null, b.phone ?? l.phone, l.city, b.district ?? l.district, b.preferredLanguage ?? 'ru', c.userId]);
      await q(t, `update leads set patient_id=$2 where id=$1`, [id, p.id]);
      await q(t, `update consultations set patient_id=$2 where lead_id=$1`, [id, p.id]);
      await q(t, `insert into clinical_profiles(patient_id) values ($1)`, [p.id]);
      await audit(t, c, 'patient.create', 'patient', p.id, { patientId: p.id });
      return p;
    });
    reply.status(201); return p;
  });
}

export { has };
