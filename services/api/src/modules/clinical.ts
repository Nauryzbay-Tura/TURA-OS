import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { getPool, q, one, tx, Db } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, assertPatientAccess, branchFilter, Ctx } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { hidden, conflict, badRequest } from '../core/errors.js';
import { hashPassword } from '../core/auth.js';
import { moveLead } from './crm.js';
import { fmtKzt } from '../core/money.js';
import { assertOrgUser, nextInvoiceNumber, idempotent } from '../core/guards.js';
import { resolvePlan } from './compensation.js';
import { checkPassword } from '../core/crypto.js';
import { templateFor } from './documents.js';
import { assertPeriodOpen } from './periods.js';

// ── Assessment template schema & scoring ──
type Field = { key: string; label: string; type: 'int' | 'number'; min: number; max: number };
type TemplateSchema = { fields: Field[]; total: 'sum' | 'field' | 'none'; totalField?: string; higherIsBetter: boolean; unit?: string };

export function scoreAssessment(schema: TemplateSchema, values: Record<string, unknown>): number | null {
  for (const f of schema.fields) {
    const v = values[f.key];
    if (typeof v !== 'number' || Number.isNaN(v)) throw badRequest(`Поле «${f.label}» обязательно`);
    if (f.type === 'int' && !Number.isInteger(v)) throw badRequest(`Поле «${f.label}» должно быть целым`);
    if (v < f.min || v > f.max) throw badRequest(`Поле «${f.label}» вне диапазона ${f.min}–${f.max}`);
  }
  const extra = Object.keys(values).filter((k) => !schema.fields.some((f) => f.key === k));
  if (extra.length) throw badRequest(`Неизвестные поля: ${extra.join(', ')}`);
  if (schema.total === 'sum') return schema.fields.reduce((a, f) => a + (values[f.key] as number), 0);
  if (schema.total === 'field') return values[schema.totalField!] as number;
  return null;
}


export async function clinicalRoutes(app: FastifyInstance) {
  const db = getPool();

  // ───── Patients (identity/contact — commercial layer) ─────
  app.get('/patients', async (req) => {
    const c = auth(req); requirePerm(c, 'patient.read', 'clinical.read');
    const [bf, bp] = branchFilter(c, 'p.branch_id', 2);
    return q(db, `select p.id, p.full_name, p.phone, p.district, p.created_at,
                    (select status from courses where patient_id=p.id order by created_at desc limit 1) as last_course_status,
                    (select count(*)::int from courses where patient_id=p.id and status <> 'cancelled') as courses_count
                  from patients p where p.organization_id=$1 and ${bf} order by p.created_at desc limit 500`, [c.orgId, ...bp]);
  });

  app.get('/patients/:id', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'identity');
    const p = await one(db, `select * from patients where id=$1`, [id]);
    const courses = await q(db, `select c.*, s.name as service_name,
        (select count(*)::int from therapy_sessions ts where ts.course_id=c.id and ts.status='completed') as sessions_done,
        (select a.id from assignments a where a.course_id=c.id order by a.created_at desc limit 1) as assignment_id,
        (select a.status from assignments a where a.course_id=c.id order by a.created_at desc limit 1) as assignment_status,
        (select u.full_name from assignments a join specialists sp on sp.id=a.specialist_id join users u on u.id=sp.user_id
           where a.course_id=c.id and a.status in ('assigned','active','completed') order by a.created_at desc limit 1) as specialist_name
      from courses c join services s on s.id=c.service_id where c.patient_id=$1 order by c.created_at`, [id]);
    const consents = await q(db, `select * from consents where patient_id=$1 order by granted_at`, [id]);
    const lead = await one(db, `select l.id, l.stage_code, s.name as source_name, pa.name as partner_name, l.partner_id
                                  from leads l left join lead_sources s on s.id=l.source_id left join partners pa on pa.id=l.partner_id
                                 where l.patient_id=$1 order by l.created_at limit 1`, [id]);
    const invoices = c.perms.has('finance.read') || c.perms.has('finance.write') || c.perms.has('course.read')
      ? await q(db, `select i.*, coalesce((select sum(amount_minor) from payments where invoice_id=i.id and status='confirmed'),0)::bigint as paid_minor
                       from invoices i where patient_id=$1 order by issued_at`, [id]) : [];
    const payments = invoices.length ? await q(db, `select p.* from payments p join invoices i on i.id=p.invoice_id where i.patient_id=$1 order by p.paid_at`, [id]) : [];
    return { ...p, courses, consents, lead, invoices, payments };
  });

  app.post('/patients/:id/consents', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'patient.write', 'clinical.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'identity');
    const b = parse(z.object({ kind: z.enum(['personal_data', 'medical_treatment', 'family_access', 'media_use', 'ai_processing', 'referrer_sharing']), grantedByName: z.string().min(1), basis: z.string().optional(), documentRef: z.string().optional() }), req.body);
    const r = await one(db, `insert into consents(patient_id, kind, granted_by_name, basis, document_ref, recorded_by) values ($1,$2,$3,$4,$5,$6) returning *`,
      [id, b.kind, b.grantedByName, b.basis ?? 'patient_consent', b.documentRef ?? null, c.userId]);
    await audit(db, c, 'consent.grant', 'consent', r.id, { patientId: id, details: { kind: b.kind } });
    reply.status(201); return r;
  });

  app.post('/consents/:id/revoke', async (req) => {
    const c = auth(req); requirePerm(c, 'patient.write', 'clinical.write');
    const { id } = req.params as { id: string };
    const cs = await one(db, `select * from consents where id=$1`, [id]);
    if (!cs) throw hidden('consent');
    await assertPatientAccess(db, c, cs.patient_id, 'identity');
    await q(db, `update consents set revoked_at=now() where id=$1`, [id]);
    await audit(db, c, 'consent.revoke', 'consent', id, { patientId: cs.patient_id });
    return { ok: true };
  });

  // Family access: create (or reuse) a family account and link it under an active family_access consent.
  app.post('/patients/:id/family', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'patient.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'identity');
    const b = parse(z.object({ fullName: z.string().min(1), email: z.string().email(), relation: z.string().min(1), consentId: z.string().uuid(), initialPassword: z.string().min(1).max(200) }), req.body);
    const pwErr = checkPassword(b.initialPassword, b.email); if (pwErr) throw badRequest(pwErr);
    const cs = await one(db, `select * from consents where id=$1 and patient_id=$2 and kind='family_access' and revoked_at is null`, [b.consentId, id]);
    if (!cs) throw badRequest('Нужно действующее согласие family_access');
    const r = await tx(async (t) => {
      let u = await one(t, `select u.id, u.organization_id,
          exists(select 1 from user_roles r where r.user_id=u.id and r.revoked_at is null and r.role_code not in ('family_member','patient')) as is_staff
          from users u where lower(email)=lower($1)`, [b.email]);
      // A-01: never link an account from another organisation or a staff account as "family".
      if (u && (u.organization_id !== c.orgId || u.is_staff)) throw conflict('Этот email уже используется другой учётной записью');
      if (!u) {
        u = await one(t, `insert into users(organization_id, email, full_name, password_hash, must_change_password) values ($1,$2,$3,$4,true) returning id`,
          [c.orgId, b.email, b.fullName, await hashPassword(b.initialPassword)]);
        await q(t, `insert into user_roles(user_id, role_code, granted_by) values ($1,'family_member',$2)`, [u.id, c.userId]);
      }
      const fm = await one(t, `insert into family_members(patient_id, user_id, relation, consent_id) values ($1,$2,$3,$4) returning *`, [id, u.id, b.relation, b.consentId]);
      await audit(t, c, 'family.link', 'family_member', fm.id, { patientId: id });
      return fm;
    });
    reply.status(201); return r;
  });

  // ───── Clinical (medical layer) ─────
  app.get('/patients/:id/clinical', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'clinical');
    const [profile, assessments, goals, plans, incidents, documents, sessions] = await Promise.all([
      one(db, `select cp.*, u.full_name as physician_name from clinical_profiles cp left join users u on u.id=cp.responsible_physician_id where patient_id=$1`, [id]),
      q(db, `select a.*, t.name as template_name, ua.full_name as author_name, us.full_name as signed_by_name
               from assessments a join assessment_templates t on t.code=a.template_code
               join users ua on ua.id=a.author_id left join users us on us.id=a.signed_by
              where patient_id=$1 order by created_at`, [id]),
      q(db, `select * from rehab_goals where patient_id=$1 order by created_at`, [id]),
      q(db, `select tp.*, u.full_name as author_name from treatment_plans tp join users u on u.id=tp.author_id where patient_id=$1 order by created_at`, [id]),
      q(db, `select * from incidents where patient_id=$1 order by created_at desc`, [id]),
      q(db, `select id, kind, title, status, visible_to_family, created_at, approved_at, course_id from documents where patient_id=$1 order by created_at`, [id]),
      q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.status, ts.report_status, ts.interventions, ts.patient_response, ts.assistance_level,
                    ts.observations, ts.safety_notes, ts.adverse_event, ts.family_recommendations, ts.next_plan, u.full_name as specialist_name
               from therapy_sessions ts join courses c on c.id=ts.course_id join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
              where c.patient_id=$1 order by ts.scheduled_start`, [id]),
    ]);
    await audit(db, c, 'patient.clinical.read', 'patient', id, { patientId: id });
    return { profile, assessments, goals, plans, incidents, documents, sessions };
  });

  app.put('/patients/:id/clinical-profile', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'clinical');
    const b = parse(z.object({
      primaryDiagnosis: z.string().max(500).optional(), icd10: z.string().max(20).optional(), onsetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      comorbidities: z.string().max(2000).optional(), history: z.string().max(8000).optional(), contraindications: z.string().max(2000).optional(),
      riskLevel: z.number().int().min(1).max(3).optional(), redFlags: z.string().max(2000).optional(), responsiblePhysicianId: z.string().uuid().optional(),
    }), req.body);
    await assertOrgUser(db, c, b.responsiblePhysicianId, 'physician');
    await q(db, `update clinical_profiles set primary_diagnosis=coalesce($2,primary_diagnosis), icd10=coalesce($3,icd10), onset_date=coalesce($4,onset_date),
                 comorbidities=coalesce($5,comorbidities), history=coalesce($6,history), contraindications=coalesce($7,contraindications),
                 risk_level=coalesce($8,risk_level), red_flags=coalesce($9,red_flags), responsible_physician_id=coalesce($10,responsible_physician_id),
                 updated_by=$11, updated_at=now() where patient_id=$1`,
      [id, b.primaryDiagnosis ?? null, b.icd10 ?? null, b.onsetDate ?? null, enc(b.comorbidities ?? null), enc(b.history ?? null), enc(b.contraindications ?? null),
        b.riskLevel ?? null, enc(b.redFlags ?? null), b.responsiblePhysicianId ?? null, c.userId]);
    await audit(db, c, 'patient.clinical.update', 'clinical_profile', id, { patientId: id, details: { fields: Object.keys(b) } });
    return { ok: true };
  });

  app.get('/clinical/templates', async (req) => {
    auth(req);
    return q(db, `select * from assessment_templates order by name`);
  });

  app.post('/patients/:id/assessments', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'clinical');
    const b = parse(z.object({ templateCode: z.string(), kind: z.enum(['baseline', 'interim', 'reassessment']), courseId: z.string().uuid().optional(), values: z.record(z.string(), z.number()) }), req.body);
    const t = await one(db, `select * from assessment_templates where code=$1`, [b.templateCode]);
    if (!t) throw badRequest('unknown template');
    if (b.courseId && !(await one(db, `select 1 from courses where id=$1 and patient_id=$2`, [b.courseId, id]))) throw badRequest('course mismatch');
    const total = scoreAssessment(t.schema, b.values);
    const r = await one(db, `insert into assessments(patient_id, course_id, kind, template_code, values, total, author_id) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [id, b.courseId ?? null, b.kind, b.templateCode, JSON.stringify(b.values), total, c.userId]);
    await audit(db, c, 'assessment.create', 'assessment', r.id, { patientId: id });
    reply.status(201); return r;
  });

  app.post('/assessments/:id/sign', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.sign');
    const { id } = req.params as { id: string };
    const a = await one(db, `select * from assessments where id=$1`, [id]);
    if (!a) throw hidden('assessment');
    await assertPatientAccess(db, c, a.patient_id, 'clinical');
    if (a.status === 'signed') throw conflict('already signed');
    await q(db, `update assessments set status='signed', signed_by=$2, signed_at=now() where id=$1`, [id, c.userId]);
    await audit(db, c, 'assessment.sign', 'assessment', id, { patientId: a.patient_id });
    // Step 16: a signed reassessment moves the course/lead forward.
    if (a.kind === 'reassessment' && a.course_id) {
      await q(db, `update courses set status='reassessment' where id=$1 and status='active'`, [a.course_id]);
      const l = await one(db, `select l.id from leads l join courses co on co.patient_id=l.patient_id where co.id=$1 limit 1`, [a.course_id]);
      if (l) await moveLead(db, c, l.id, 'reassessment');
    }
    return { ok: true };
  });

  app.post('/patients/:id/goals', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'clinical');
    const b = parse(z.object({ horizon: z.enum(['short', 'long']), text: z.string().min(3).max(1000), baseline: z.string().max(500).optional(), target: z.string().max(500).optional(), reviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), courseId: z.string().uuid().optional() }), req.body);
    const r = await one(db, `insert into rehab_goals(patient_id, course_id, horizon, text, baseline, target, review_date, responsible_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$8) returning *`,
      [id, b.courseId ?? null, b.horizon, b.text, b.baseline ?? null, b.target ?? null, b.reviewDate ?? null, c.userId]);
    await audit(db, c, 'goal.create', 'rehab_goal', r.id, { patientId: id });
    reply.status(201); return r;
  });

  app.patch('/goals/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    const g = await one(db, `select * from rehab_goals where id=$1`, [id]);
    if (!g) throw hidden('goal');
    await assertPatientAccess(db, c, g.patient_id, 'clinical');
    const b = parse(z.object({ status: z.enum(['active', 'achieved', 'partially', 'not_achieved', 'revised']), gasScore: z.number().int().min(-2).max(2).optional(), revisionReason: z.string().optional() }), req.body);
    if (b.status === 'revised' && !b.revisionReason) throw badRequest('Укажите причину корректировки цели');
    await q(db, `update rehab_goals set status=$2, gas_score=coalesce($3,gas_score), revision_reason=coalesce($4,revision_reason) where id=$1`, [id, b.status, b.gasScore ?? null, b.revisionReason ?? null]);
    await audit(db, c, 'goal.update', 'rehab_goal', id, { patientId: g.patient_id, details: b });
    return { ok: true };
  });

  app.post('/patients/:id/plans', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'clinical');
    const b = parse(z.object({ summary: z.string().min(3).max(8000), approaches: z.string().max(2000).optional(), precautions: z.string().max(2000).optional(),
      requiredMetrics: z.array(z.enum(['bp', 'hr', 'spo2'])).default([]), revisesPlanId: z.string().uuid().optional(), changeReason: z.string().max(1000).optional() }), req.body);
    let prev: any = null;
    if (b.revisesPlanId) {
      prev = await one(db, `select * from treatment_plans where id=$1 and patient_id=$2`, [b.revisesPlanId, id]);
      if (!prev) throw badRequest('plan not found');
      if (!b.changeReason) throw badRequest('Укажите причину изменения плана');
    }
    const r = await one(db, `insert into treatment_plans(patient_id, summary, approaches, precautions, required_metrics, author_id, version, previous_id, change_reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [id, enc(b.summary), enc(b.approaches ?? null), enc(b.precautions ?? null), b.requiredMetrics, c.userId, prev ? prev.version + 1 : 1, prev?.id ?? null, enc(b.changeReason ?? null)]);
    await audit(db, c, 'plan.create', 'treatment_plan', r.id, { patientId: id });
    reply.status(201); return r;
  });

  app.post('/plans/:id/approve', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.sign');
    const { id } = req.params as { id: string };
    const p = await one(db, `select * from treatment_plans where id=$1`, [id]);
    if (!p) throw hidden('plan');
    await assertPatientAccess(db, c, p.patient_id, 'clinical');
    await q(db, `update treatment_plans set status='approved', approved_by=$2 where id=$1`, [id, c.userId]);
    await audit(db, c, 'plan.approve', 'treatment_plan', id, { patientId: p.patient_id });
    return { ok: true };
  });

  app.post('/consultations/:id/complete', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    const co = await one(db, `select co.*, l.organization_id from consultations co join leads l on l.id=co.lead_id where co.id=$1`, [id]);
    if (!co || co.organization_id !== c.orgId) throw hidden('consultation');
    await tx(async (t) => {
      const upd = await q(t, `update consultations set status='done' where id=$1 and status='scheduled' returning id`, [id]);
      if (!upd.length) throw conflict('Консультация уже завершена или отменена');
      await moveLead(t, c, co.lead_id, 'consultation_done');
      if (co.patient_id && co.price_minor > 0) {
        await q(t, `insert into invoices(organization_id, patient_id, consultation_id, number, amount_minor, created_by) values ($1,$2,$3,$4,$5,$6)`,
          [c.orgId, co.patient_id, id, await nextInvoiceNumber(t, c.orgId), co.price_minor, c.userId]);
      }
      await audit(t, c, 'consultation.complete', 'consultation', id, { patientId: co.patient_id });
    });
    return { ok: true };
  });

  // ───── Courses (step 7) & next course (step 19) ─────
  app.post('/patients/:id/courses', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'course.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'identity');
    const b = parse(z.object({ serviceCode: z.string(), discountMinor: z.number().int().min(0).default(0), previousCourseId: z.string().uuid().optional() }), req.body);
    const svc = await one(db, `select * from services where organization_id=$1 and code=$2 and is_active and kind='course'`, [c.orgId, b.serviceCode]);
    if (!svc) throw badRequest('unknown course service');
    if (b.discountMinor > svc.price_minor) throw badRequest('discount exceeds price');
    if (b.previousCourseId) {
      // Next course only with clinical grounds: a SIGNED reassessment on the previous course.
      const prev = await one(db, `select * from courses where id=$1 and patient_id=$2`, [b.previousCourseId, id]);
      if (!prev) throw badRequest('previous course mismatch');
      const re = await one(db, `select 1 from assessments where course_id=$1 and kind='reassessment' and status='signed'`, [b.previousCourseId]);
      if (!re) throw conflict('Повторный курс возможен после подписанной переоценки предыдущего курса');
      // Renewal = clinical indication + patient's goals + patient's agreement (directive §9)
      const out = await one(db, `select decision, patient_agreed from course_outcomes where course_id=$1`, [b.previousCourseId]);
      if (out?.decision !== 'next_course_recommended') throw conflict('Нет клинического решения «рекомендован следующий курс»');
      if (out.patient_agreed !== true) throw conflict('Нет согласия пациента/семьи на следующий курс');
    }
    return idempotent(req, reply, c, () => tx(async (t) => {
      const lead = await one(t, `select id from leads where patient_id=$1 order by created_at limit 1`, [id]);
      const course = await one(t, `insert into courses(organization_id, patient_id, service_id, previous_course_id, lead_id, sessions_planned, price_minor, discount_minor, is_repeat, created_by)
                                   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
        [c.orgId, id, svc.id, b.previousCourseId ?? null, lead?.id ?? null, svc.sessions_count, svc.price_minor, b.discountMinor, !!b.previousCourseId, c.userId]);
      const inv = await one(t, `insert into invoices(organization_id, patient_id, course_id, number, amount_minor, created_by) values ($1,$2,$3,$4,$5,$6) returning *`,
        [c.orgId, id, course.id, await nextInvoiceNumber(t, c.orgId), svc.price_minor - b.discountMinor, c.userId]);
      if (lead) await moveLead(t, c, lead.id, b.previousCourseId ? 'repeat_course' : 'awaiting_payment');
      await audit(t, c, 'course.create', 'course', course.id, { patientId: id, details: { price: fmtKzt(svc.price_minor), discount: b.discountMinor } });
      return { ...course, invoice: inv };
    }));
  });

  // A-17: early termination. Future sessions cancelled; invoice adjusted to the value actually delivered (history kept).
  app.post('/courses/:id/cancel', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.confirm', 'clinical.sign');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ reason: z.string().min(3).max(1000) }), req.body);
    return tx(async (t) => {
      const co = await one(t, `select * from courses where id=$1 and organization_id=$2 for update`, [id, c.orgId]);
      if (!co) throw hidden('course');
      if (['completed', 'cancelled'].includes(co.status)) throw conflict(`course is ${co.status}`);
      await q(t, `update therapy_sessions set status='cancelled' where course_id=$1 and status='scheduled'`, [id]);
      await q(t, `update assignments set status='cancelled' where course_id=$1 and status not in ('completed','cancelled')`, [id]);
      const done = (await one(t, `select count(*)::int n from therapy_sessions where course_id=$1 and status='completed'`, [id])).n;
      const net = co.price_minor - co.discount_minor;
      const delivered = co.sessions_planned ? Math.floor(net / co.sessions_planned) * done + Math.min(done, net % co.sessions_planned) : 0;
      await q(t, `update invoices set adjusted_amount_minor=$2, adjustment_reason=$3 where course_id=$1 and status <> 'cancelled'`, [id, delivered, `Досрочное завершение: ${b.reason}`]);
      await q(t, `update courses set status='cancelled', cancel_reason=$2, cancelled_at=now() where id=$1`, [id, b.reason]);
      await audit(t, c, 'course.cancel', 'course', id, { patientId: co.patient_id, details: { reason: b.reason, sessionsDone: done, deliveredMinor: delivered } });
      return { ok: true, sessionsDone: done, deliveredMinor: delivered };
    });
  });

  app.get('/courses/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'course.read', 'clinical.read');
    const { id } = req.params as { id: string };
    const co = await one(db, `select c.*, s.name as service_name from courses c join services s on s.id=c.service_id where c.id=$1 and c.organization_id=$2`, [id, c.orgId]);
    if (!co) throw hidden('course');
    await assertPatientAccess(db, c, co.patient_id, 'identity');
    const sessions = await q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.scheduled_end, ts.status, ts.report_status, u.full_name as specialist_name
                                    from therapy_sessions ts join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
                                   where course_id=$1 order by seq`, [id]);
    const assignments = await q(db, `select * from assignments where course_id=$1 order by created_at`, [id]);
    return { ...co, sessions, assignments };
  });

  app.post('/courses/:id/complete', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.sign', 'assignment.confirm');
    const { id } = req.params as { id: string };
    const co = await one(db, `select * from courses where id=$1 and organization_id=$2`, [id, c.orgId]);
    if (!co) throw hidden('course');
    const open = await one(db, `select count(*)::int n from therapy_sessions where course_id=$1 and status='scheduled'`, [id]);
    if (open.n > 0) throw conflict(`Есть ${open.n} незавершённых занятий`);
    await tx(async (t) => {
      await q(t, `update courses set status='completed', completed_at=now() where id=$1`, [id]);
      // per_course remuneration: one accrual per specialist who delivered sessions, on completion date
      const today = new Date().toISOString().slice(0, 10);
      for (const sp of await q(t, `select distinct specialist_id from therapy_sessions where course_id=$1 and status='completed'`, [id])) {
        const plan = await resolvePlan(t, c.orgId, sp.specialist_id, co.service_id, today);
        if (plan?.model === 'per_course') {
          await assertPeriodOpen(t, c.orgId, today);
          await q(t, `insert into accruals(specialist_id, course_id, amount_minor, kind, compensation_plan_id, service_date) values ($1,$2,$3,'per_course',$4,$5)`,
            [sp.specialist_id, id, plan.amount_minor, plan.id, today]);
        }
      }
      await q(t, `update assignments set status='completed' where course_id=$1 and status in ('assigned','active')`, [id]);
      if (co.lead_id) await moveLead(t, c, co.lead_id, 'course_completed');
      await audit(t, c, 'course.complete', 'course', id, { patientId: co.patient_id });
    });
    return { ok: true };
  });

  // ───── Documents (drafts generated from data; approval required) ─────
  app.post('/patients/:id/documents/generate', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    await assertPatientAccess(db, c, id, 'clinical');
    const b = parse(z.object({ kind: z.enum(['initial_conclusion', 'repeat_conclusion', 'rehab_plan', 'course_report', 'family_recommendations', 'referrer_letter']), courseId: z.string().uuid().optional() }), req.body);
    const p = await one(db, `select * from patients where id=$1`, [id]);
    const prof = await one(db, `select * from clinical_profiles where patient_id=$1`, [id]);
    const assess = await q(db, `select a.*, t.name, t.schema from assessments a join assessment_templates t on t.code=a.template_code
                                 where patient_id=$1 and status='signed' ${b.courseId ? 'and (course_id=$2 or kind=\'baseline\')' : ''} order by created_at`, b.courseId ? [id, b.courseId] : [id]);
    const goals = await q(db, `select * from rehab_goals where patient_id=$1 order by created_at`, [id]);
    const recs = b.courseId ? await q(db, `select family_recommendations from therapy_sessions where course_id=$1 and report_status='confirmed' and family_recommendations is not null group by family_recommendations order by min(seq)`, [b.courseId]) : [];
    const sessionsDone = b.courseId ? (await one(db, `select count(*)::int n from therapy_sessions where course_id=$1 and status='completed'`, [b.courseId])).n : null;
    const byTpl = new Map<string, any[]>();
    for (const a of assess) byTpl.set(a.template_code, [...(byTpl.get(a.template_code) ?? []), a]);
    const dyn = [...byTpl.values()].map((arr) => {
      const first = arr[0], last = arr[arr.length - 1];
      const unit = first.schema.unit ? ` ${first.schema.unit}` : '';
      return arr.length > 1 ? `- ${first.name}: ${first.total}${unit} → ${last.total}${unit} (${first.schema.higherIsBetter ? 'больше — лучше' : 'меньше — лучше'})`
        : `- ${first.name}: ${first.total}${unit}`;
    });
    const titles: Record<string, string> = { initial_conclusion: 'Первичное консультативное заключение', repeat_conclusion: 'Повторное консультативное заключение', rehab_plan: 'Индивидуальный план реабилитации', course_report: 'Отчёт о прохождении курса', family_recommendations: 'Рекомендации для семьи', referrer_letter: 'Заключение для направившего врача' };
    const tpl = await templateFor(db, c.orgId, b.kind);
    titles[b.kind] = tpl.title;
    const body = [
      `# ${titles[b.kind]}`, '', `**Пациент:** ${p.full_name}${p.birth_date ? `, д.р. ${p.birth_date}` : ''}`,
      prof?.primary_diagnosis ? `**Основной диагноз:** ${prof.primary_diagnosis}${prof.icd10 ? ` (${prof.icd10})` : ''}` : '',
      sessionsDone !== null ? `**Проведено занятий:** ${sessionsDone}` : '', '',
      '## Функциональная оценка (подписанные данные)', dyn.length ? dyn.join('\n') : '_Нет подписанных оценок_', '',
      '## Реабилитационные цели', goals.length ? goals.map((g) => `- [${g.horizon === 'short' ? 'краткосрочная' : 'долгосрочная'}] ${g.text} — статус: ${g.status}`).join('\n') : '_Цели не заданы_', '',
      recs.length ? '## Рекомендации семье\n' + recs.map((r) => `- ${r.family_recommendations}`).join('\n') : '',
      '', '---', '_Черновик сформирован автоматически из подтверждённых данных TURA OS. Требует проверки и утверждения уполномоченным специалистом._',
    ].filter((x) => x !== '').join('\n');
    const r = await one(db, `insert into documents(patient_id, course_id, kind, title, body_md, author_id) values ($1,$2,$3,$4,$5,$6) returning *`,
      [id, b.courseId ?? null, b.kind, titles[b.kind], enc(body), c.userId]);
    await audit(db, c, 'document.generate', 'document', r.id, { patientId: id });
    reply.status(201); return r;
  });

  app.get('/documents/:id', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const d = await one(db, `select * from documents where id=$1`, [id]);
    if (!d) throw hidden('document');
    await assertPatientAccess(db, c, d.patient_id, 'clinical');
    await audit(db, c, 'document.read', 'document', id, { patientId: d.patient_id });
    return d;
  });

  app.post('/documents/:id/approve', async (req) => {
    const c = auth(req); requirePerm(c, 'document.approve');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ visibleToFamily: z.boolean().default(false), bodyMd: z.string().max(50000).optional() }), req.body);
    const d = await one(db, `select * from documents where id=$1`, [id]);
    if (!d) throw hidden('document');
    await assertPatientAccess(db, c, d.patient_id, 'clinical');
    if (d.status === 'approved') throw conflict('already approved');
    await q(db, `update documents set status='approved', approved_by=$2, approved_at=now(), visible_to_family=$3, body_md=coalesce($4, body_md) where id=$1`,
      [id, c.userId, b.visibleToFamily, enc(b.bodyMd ?? null)]);
    await audit(db, c, 'document.approve', 'document', id, { patientId: d.patient_id });
    return { ok: true };
  });

  // ───── Incidents ─────
  app.post('/incidents', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'incident.report');
    const b = parse(z.object({ patientId: z.string().uuid(), sessionId: z.string().uuid().optional(), severity: z.enum(['low', 'moderate', 'high', 'critical']), description: z.string().min(3).max(4000), sessionStopped: z.boolean().default(false) }), req.body);
    await assertPatientAccess(db, c, b.patientId, 'clinical');
    const r = await reportIncident(db, c, b);
    reply.status(201); return r;
  });

  app.post('/incidents/:id/review', async (req) => {
    const c = auth(req); requirePerm(c, 'incident.review');
    const { id } = req.params as { id: string };
    const i = await one(db, `select * from incidents where id=$1`, [id]);
    if (!i) throw hidden('incident');
    await assertPatientAccess(db, c, i.patient_id, 'clinical');
    await q(db, `update incidents set status='reviewed', reviewed_by=$2 where id=$1`, [id, c.userId]);
    await audit(db, c, 'incident.review', 'incident', id, { patientId: i.patient_id });
    return { ok: true };
  });
}

export async function reportIncident(db: Db, c: Ctx, b: { patientId: string; sessionId?: string; severity: string; description: string; sessionStopped: boolean }) {
  const r = await one(db, `insert into incidents(patient_id, session_id, reported_by, severity, description, session_stopped) values ($1,$2,$3,$4,$5,$6) returning *`,
    [b.patientId, b.sessionId ?? null, c.userId, b.severity, enc(b.description), b.sessionStopped]);
  const prof = await one(db, `select responsible_physician_id from clinical_profiles where patient_id=$1`, [b.patientId]);
  const targets = new Set<string>();
  if (prof?.responsible_physician_id) targets.add(prof.responsible_physician_id);
  for (const u of await q(db, `select distinct ur.user_id from user_roles ur join users u on u.id=ur.user_id
                                where u.organization_id=$1 and ur.role_code in ('medical_director','clinical_supervisor') and ur.revoked_at is null`, [c.orgId])) targets.add(u.user_id);
  for (const t of targets) await notify(db, t, 'incident', `Инцидент (${b.severity})${b.sessionStopped ? ' — занятие остановлено' : ''}`, b.description.slice(0, 200));
  await audit(db, c, 'incident.report', 'incident', r.id, { patientId: b.patientId, details: { severity: b.severity } });
  return r;
}
