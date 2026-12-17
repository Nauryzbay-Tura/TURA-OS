import { FastifyInstance } from 'fastify';
import { enc, encFields } from '../../core/fieldcrypt.js';
import { z } from 'zod';
import { getPool, q, one, tx, Db } from '../../db/index.js';
import { auth, parse } from '../../app.js';
import { requirePerm, assertPatientAccess, Ctx } from '../../core/rbac.js';
import { audit, notify } from '../../core/audit.js';
import { hidden, conflict, badRequest, forbidden } from '../../core/errors.js';
import { moveLead } from '../crm.js';
import { reportIncident } from '../clinical.js';
import { rank, Candidate, DEFAULT_WEIGHTS, MatchWeights } from './matching.js';
import { resolvePlan, sessionAccrual } from '../compensation.js';
import { assertPeriodOpen } from '../periods.js';
import { planSlots, localTs } from '../dispatch/planner.js';
import { StructuredSchema, requiredMetrics, validateRequired, safetyAlerts, summarize, DEFAULT_CATEGORIES } from './report.js';

const TZ = 'Asia/Almaty';

/** Planned slots: consecutive days from start_date skipping Sundays. Returns local 'YYYY-MM-DD' strings. */
export function planDates(startDate: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(startDate + 'T00:00:00Z');
  while (out.length < n) {
    if (d.getUTCDay() !== 0) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

async function weights(db: Db, orgId: string): Promise<MatchWeights> {
  const s = await one(db, `select value from settings where organization_id=$1 and key='matching.weights'`, [orgId]);
  return s?.value ?? DEFAULT_WEIGHTS;
}

async function loadAssignment(db: Db, ctx: Ctx, id: string) {
  const a = await one(db, `select a.*, c.patient_id, c.organization_id, c.lead_id, c.status as course_status, p.preferred_language, p.district as patient_district
                             from assignments a join courses c on c.id=a.course_id join patients p on p.id=c.patient_id where a.id=$1`, [id]);
  if (!a || a.organization_id !== ctx.orgId) throw hidden('assignment');
  return a;
}

export async function computeMatches(db: Db, ctx: Ctx, a: any) {
  const sps = await q(db, `
    select sp.*, u.full_name,
      coalesce(array(select competency_code from specialist_competencies sc where sc.specialist_id=sp.id and sc.verified_at is not null
                      and (sc.valid_until is null or sc.valid_until >= current_date)), '{}') as comps,
      (select count(*)::int from assignments x where x.specialist_id=sp.id and x.status in ('assigned','active')) as active_courses,
      coalesce(array(select distinct c.patient_id::text from assignments x join courses c on c.id=x.course_id
                      where x.specialist_id=sp.id and x.status in ('assigned','active','completed')), '{}') as treated
      from specialists sp join users u on u.id=sp.user_id
     where u.organization_id=$1`, [ctx.orgId]);
  const cands: Candidate[] = [];
  for (const s of sps) {
    const plan = a.start_date && a.session_time && s.is_active
      ? await planSlots(db, { specialistId: s.id, startDate: a.start_date, time: a.session_time, minutes: a.session_minutes, count: a.sessions_count, district: a.district, patientId: a.patient_id, excludeAssignmentId: a.id })
      : null;
    cands.push({
      specialistId: s.id, name: s.full_name, isActive: s.is_active, maxRiskLevel: s.max_risk_level, level: s.tura_level,
      verifiedCompetencies: s.comps, districts: s.districts, languages: s.languages, qualityScore: s.quality_score,
      activeCourses: s.active_courses, maxActiveCourses: s.max_active_courses, treatedPatientIds: s.treated,
      hasScheduleConflict: !!(a.start_date && a.session_time) && !plan,
      startShiftDays: plan ? Math.round((localTs(plan.firstDate, '00:00').getTime() - localTs(a.start_date, '00:00').getTime()) / 864e5) : 0,
    });
  }
  return rank({ requiredCompetencies: a.required_competencies, riskLevel: a.risk_level, complexity: a.complexity, district: a.district,
    language: a.preferred_language, patientId: a.patient_id }, cands, await weights(db, ctx.orgId));
}

export async function marketplaceRoutes(app: FastifyInstance) {
  const db = getPool();

  // Step 9: create a closed-marketplace assignment for a paid course.
  app.post('/courses/:id/assignments', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'assignment.manage');
    const { id } = req.params as { id: string };
    const co = await one(db, `select co.*, s.default_payout_per_session_minor, cp.risk_level, p.district
                                from courses co join services s on s.id=co.service_id join patients p on p.id=co.patient_id
                                left join clinical_profiles cp on cp.patient_id=co.patient_id where co.id=$1 and co.organization_id=$2`, [id, c.orgId]);
    if (!co) throw hidden('course');
    const b = parse(z.object({
      rehabType: z.string().min(2).max(100), requiredCompetencies: z.array(z.string()).default([]), complexity: z.number().int().min(1).max(3).default(1),
      riskLevel: z.number().int().min(1).max(3).optional(), district: z.string().optional(), preferredSchedule: z.string().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), sessionTime: z.string().regex(/^\d{2}:\d{2}$/), sessionMinutes: z.number().int().min(15).max(180).default(60),
      payoutPerSessionMinor: z.number().int().min(0).optional(), needsSupervision: z.boolean().default(false), requirements: z.string().max(2000).optional(),
    }), req.body);
    // Clinical risk can only be raised, never lowered below the clinical profile.
    const risk = Math.max(b.riskLevel ?? 1, co.risk_level ?? 1);
    const r = await tx(async (t) => {
      const a = await one(t, `insert into assignments(course_id, rehab_type, required_competencies, complexity, risk_level, district, preferred_schedule, start_date, session_time,
                              session_minutes, sessions_count, payout_per_session_minor, needs_supervision, requirements, created_by)
                             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *`,
        [id, b.rehabType, b.requiredCompetencies, b.complexity, risk, b.district ?? co.district, b.preferredSchedule ?? null, b.startDate, b.sessionTime,
          b.sessionMinutes, co.sessions_planned, b.payoutPerSessionMinor ?? co.default_payout_per_session_minor, b.needsSupervision, b.requirements ?? null, c.userId]);
      if (co.lead_id) await moveLead(t, c, co.lead_id, 'specialist_matching');
      await audit(t, c, 'assignment.create', 'assignment', a.id, { patientId: co.patient_id });
      return a;
    });
    reply.status(201); return r;
  });

  app.get('/assignments', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.manage', 'assignment.confirm');
    return q(db, `select a.id, a.status, a.rehab_type, a.risk_level, a.district, a.start_date, a.session_time, a.sessions_count, a.payout_per_session_minor,
                         a.course_id, p.full_name as patient_name, p.id as patient_id, u.full_name as specialist_name,
                         (select count(*)::int from assignment_offers o where o.assignment_id=a.id and o.status='accepted') as accepted_offers
                    from assignments a join courses co on co.id=a.course_id join patients p on p.id=co.patient_id
                    left join specialists sp on sp.id=a.specialist_id left join users u on u.id=sp.user_id
                   where co.organization_id=$1 order by a.created_at desc limit 300`, [c.orgId]);
  });

  app.post('/assignments/:id/review', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    const a = await loadAssignment(db, c, id);
    if (a.status !== 'created') throw conflict(`status is ${a.status}`);
    await q(db, `update assignments set status='clinically_reviewed', reviewed_by=$2 where id=$1`, [id, c.userId]);
    await audit(db, c, 'assignment.review', 'assignment', id, { patientId: a.patient_id });
    return { ok: true };
  });

  app.get('/assignments/:id/matches', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.manage', 'assignment.confirm');
    const { id } = req.params as { id: string };
    const a = await loadAssignment(db, c, id);
    const offers = await q(db, `select o.*, u.full_name from assignment_offers o join specialists sp on sp.id=o.specialist_id join users u on u.id=sp.user_id where assignment_id=$1 order by score desc`, [id]);
    return { assignment: a, ranking: await computeMatches(db, c, a), offers };
  });

  // Step 10: publish → system ranks specialists and sends offers to the top eligible ones.
  app.post('/assignments/:id/publish', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.manage');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ topN: z.number().int().min(1).max(20).default(3) }), req.body);
    const a = await loadAssignment(db, c, id);
    // A-15: re-publishing is allowed while nobody has accepted yet (e.g. all offers declined).
    if (!['clinically_reviewed', 'offered'].includes(a.status)) throw conflict('Назначение должно пройти клиническую проверку');
    const course = await one(db, `select co.*, coalesce((select sum(p.amount_minor) from payments p join invoices i on i.id=p.invoice_id where i.course_id=co.id and p.status='confirmed'),0)::bigint as paid
                                    from courses co where id=$1`, [a.course_id]);
    if (course.paid <= 0) throw conflict('Курс не оплачен (нет подтверждённых платежей)');
    const ranking = await computeMatches(db, c, a);
    const chosen = ranking.filter((r) => r.eligible).slice(0, b.topN);
    if (!chosen.length) throw conflict('Нет подходящих специалистов', { ranking });
    await tx(async (t) => {
      for (const r of chosen) {
        await q(t, `insert into assignment_offers(assignment_id, specialist_id, score, explanation) values ($1,$2,$3,$4)
                    on conflict (assignment_id, specialist_id) do update set status='offered', score=excluded.score, explanation=excluded.explanation`,
          [id, r.specialistId, r.score, JSON.stringify(r)]);
        const u = await one(t, `select user_id from specialists where id=$1`, [r.specialistId]);
        await notify(t, u.user_id, 'offer', 'Новое предложение назначения', `${a.rehab_type}, район ${a.district ?? '—'}`);
      }
      await q(t, `update assignments set status='offered' where id=$1`, [id]);
      await audit(t, c, 'assignment.publish', 'assignment', id, { patientId: a.patient_id, details: { offered: chosen.map((x) => x.specialistId) } });
    });
    return { offered: chosen, ranking };
  });

  // ───── TURA Pro: specialist side ─────
  app.get('/pro/offers', async (req) => {
    const c = auth(req); requirePerm(c, 'marketplace.participate');
    if (!c.specialistId) return [];
    // De-identified view: no name, phone, address, birth date, diagnosis text (§11.1).
    return q(db, `select o.id, o.status, o.score, a.rehab_type, a.district, a.risk_level, a.complexity, a.start_date, a.session_time, a.session_minutes,
                         a.sessions_count, a.payout_per_session_minor, a.needs_supervision, a.requirements,
                         case when p.birth_date is null then null else (extract(year from age(p.birth_date))::int / 10 * 10) end as age_decade
                    from assignment_offers o join assignments a on a.id=o.assignment_id join courses co on co.id=a.course_id join patients p on p.id=co.patient_id
                   where o.specialist_id=$1 and o.status in ('offered','accepted') and a.status in ('offered','accepted') order by o.created_at desc`, [c.specialistId]);
  });

  // Step 11: specialist accepts (first acceptance locks the assignment awaiting confirmation)
  app.post('/pro/offers/:id/accept', async (req) => {
    const c = auth(req); requirePerm(c, 'marketplace.participate');
    const { id } = req.params as { id: string };
    return tx(async (t) => {
      const o = await one(t, `select * from assignment_offers where id=$1 and specialist_id=$2 for update`, [id, c.specialistId]);
      if (!o) throw hidden('offer');
      const a = await one(t, `select * from assignments where id=$1 for update`, [o.assignment_id]);
      if (a.status !== 'offered' || o.status !== 'offered') throw conflict('Назначение уже принято другим специалистом или закрыто');
      const pt = await one(t, `select co.patient_id from courses co where co.id=$1`, [a.course_id]);
      const plan = await planSlots(t, { specialistId: c.specialistId!, startDate: a.start_date, time: a.session_time, minutes: a.session_minutes, count: a.sessions_count, district: a.district, patientId: pt.patient_id, excludeAssignmentId: a.id });
      if (!plan) throw conflict('Нет свободных слотов в вашем расписании на весь курс');
      await q(t, `update assignment_offers set status='accepted', responded_at=now() where id=$1`, [id]);
      await q(t, `update assignments set status='accepted', specialist_id=$2 where id=$1`, [a.id, c.specialistId]);
      await audit(t, c, 'offer.accept', 'assignment_offer', id);
      return { ok: true, status: 'awaiting_confirmation' };
    });
  });

  app.post('/pro/offers/:id/decline', async (req) => {
    const c = auth(req); requirePerm(c, 'marketplace.participate');
    const { id } = req.params as { id: string };
    const r = await q(db, `update assignment_offers set status='declined', responded_at=now() where id=$1 and specialist_id=$2 and status='offered' returning id`, [id, c.specialistId]);
    if (!r.length) throw hidden('offer');
    return { ok: true };
  });

  // Step 12–13: responsible staff confirms → schedule generated, course active.
  app.post('/assignments/:id/confirm', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.confirm');
    const { id } = req.params as { id: string };
    return tx(async (t) => {
      const a = await one(t, `select a.*, co.patient_id, co.lead_id, co.organization_id from assignments a join courses co on co.id=a.course_id where a.id=$1 for update of a`, [id]);
      if (!a || a.organization_id !== c.orgId) throw hidden('assignment');
      if (a.status !== 'accepted' || !a.specialist_id) throw conflict('Нет принятого предложения для подтверждения');
      // A-10: no home visits without recorded consent to data processing and to treatment.
      const cons = await q(t, `select distinct kind from consents where patient_id=$1 and revoked_at is null and kind in ('personal_data','medical_treatment')`, [a.patient_id]);
      if (cons.length < 2) throw conflict('Нет действующих согласий пациента на обработку данных и медицинское вмешательство');
      const maxSeq = (await one(t, `select coalesce(max(seq),0)::int m, count(*) filter (where status='completed')::int done from therapy_sessions where course_id=$1`, [a.course_id]));
      // On replacement, only the remaining sessions are scheduled.
      const remaining = a.sessions_count - maxSeq.done;
      const plan = await planSlots(t, { specialistId: a.specialist_id, startDate: a.start_date, time: a.session_time, minutes: a.session_minutes, count: remaining, district: a.district, patientId: a.patient_id, excludeAssignmentId: id });
      if (!plan) throw conflict('Нет свободных слотов в расписании специалиста');
      const slots = plan.dates;
      let seq = maxSeq.m;
      for (const d of slots) {
        seq += 1;
        await q(t, `insert into therapy_sessions(course_id, assignment_id, specialist_id, seq, scheduled_start, scheduled_end)
                    values ($1,$2,$3,$4, ($5::date + $6::time) at time zone '${TZ}', ($5::date + $6::time) at time zone '${TZ}' + make_interval(mins => $7))`,
          [a.course_id, id, a.specialist_id, seq, d, a.session_time, a.session_minutes]);
      }
      await q(t, `update assignments set status='assigned', confirmed_by=$2 where id=$1`, [id, c.userId]);
      await q(t, `update assignment_offers set status = case when specialist_id=$2 then 'confirmed' else 'withdrawn' end where assignment_id=$1 and status in ('offered','accepted')`, [id, a.specialist_id]);
      await q(t, `update courses set status='active' where id=$1 and status in ('planned','active')`, [a.course_id]);
      if (a.lead_id) await moveLead(t, c, a.lead_id, 'course_active');
      const u = await one(t, `select user_id from specialists where id=$1`, [a.specialist_id]);
      await notify(t, u.user_id, 'assignment', 'Назначение подтверждено', `Сформировано ${slots.length} занятий`);
      await audit(t, c, 'assignment.confirm', 'assignment', id, { patientId: a.patient_id, details: { sessions: slots.length } });
      return { ok: true, sessionsScheduled: slots.length };
    });
  });

  // Replacement: cancel future sessions, free the course for a new assignment.
  app.post('/assignments/:id/replace', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.confirm');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ reason: z.string().min(3) }), req.body);
    const a = await loadAssignment(db, c, id);
    if (!['assigned', 'active'].includes(a.status)) throw conflict(`status is ${a.status}`);
    await tx(async (t) => {
      await q(t, `update therapy_sessions set status='cancelled' where assignment_id=$1 and status='scheduled'`, [id]);
      await q(t, `update assignments set status='replacement_needed' where id=$1`, [id]);
      await audit(t, c, 'assignment.replace', 'assignment', id, { patientId: a.patient_id, details: { reason: b.reason } });
    });
    return { ok: true };
  });

  app.get('/pro/sessions', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    if (!c.specialistId) return [];
    return q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.scheduled_end, ts.status, ts.report_status, co.sessions_planned,
                         p.id as patient_id, p.full_name as patient_name, p.phone as patient_phone, p.district, cp.risk_level, cp.red_flags, cp.contraindications
                    from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                    left join clinical_profiles cp on cp.patient_id=p.id
                   where ts.specialist_id=$1 and ts.status <> 'cancelled' order by ts.scheduled_start`, [c.specialistId]);
  });

  app.get('/pro/sessions/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    const { id } = req.params as { id: string };
    const s = await one(db, `select ts.*, co.patient_id from therapy_sessions ts join courses co on co.id=ts.course_id where ts.id=$1 and ts.specialist_id=$2`, [id, c.specialistId]);
    if (!s) throw hidden('session');
    await assertPatientAccess(db, c, s.patient_id, 'clinical');
    const plan = await one(db, `select summary, approaches, precautions from treatment_plans where patient_id=$1 and status='approved' order by created_at desc limit 1`, [s.patient_id]);
    const goals = await q(db, `select id, horizon, text, target, status from rehab_goals where patient_id=$1 and status='active'`, [s.patient_id]);
    await audit(db, c, 'patient.clinical.read', 'therapy_session', id, { patientId: s.patient_id });
    return { ...s, plan, goals };
  });

  // Step 14: session report (draft → submitted). Submission completes the session and creates the accrual (step 15).
  app.put('/pro/sessions/:id/report', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    const { id } = req.params as { id: string };
    const b = parse(z.object({
      goals: z.string().max(2000).optional(), interventions: z.string().max(4000).optional(), patientResponse: z.string().max(4000).optional(),
      assistanceLevel: z.enum(['independent', 'supervision', 'minimal', 'moderate', 'maximal', 'dependent']).optional(),
      observations: z.string().max(4000).optional(), safetyNotes: z.string().max(2000).optional(), adverseEvent: z.boolean().default(false),
      familyRecommendations: z.string().max(2000).optional(), nextPlan: z.string().max(2000).optional(), submit: z.boolean().default(false),
      structured: StructuredSchema.optional(),
    }), req.body);
    return tx(async (t) => {
      const s = await one(t, `select ts.*, co.patient_id, co.service_id, co.organization_id, co.price_minor - co.discount_minor as net, co.sessions_planned,
                                     (ts.scheduled_start at time zone 'Asia/Almaty')::date::text as service_date,
                                     extract(epoch from ts.scheduled_end - ts.scheduled_start)::int / 60 as minutes, a.payout_per_session_minor,
                                     coalesce(cp.risk_level, 1) as risk_level,
                                     coalesce((select tp.required_metrics from treatment_plans tp where tp.patient_id=co.patient_id and tp.status='approved' order by tp.created_at desc limit 1), '{}') as plan_metrics
                                from therapy_sessions ts join courses co on co.id=ts.course_id
                               left join assignments a on a.id=ts.assignment_id left join clinical_profiles cp on cp.patient_id=co.patient_id
                               where ts.id=$1 and ts.specialist_id=$2 for update of ts`, [id, c.specialistId]);
      if (!s) throw hidden('session');
      if (s.status === 'cancelled') throw conflict('session cancelled');
      if (['submitted', 'confirmed'].includes(s.report_status)) throw conflict('Отчёт уже отправлен; изменения — через клинического руководителя');
      if (b.submit && new Date(s.scheduled_start).getTime() > Date.now() + 2 * 3600e3) throw conflict('Отчёт можно отправить только после начала занятия (черновик сохранить можно)');
      let alerts: string[] = [];
      if (b.structured) {
        const names = new Map((await q(t, `select code, name from report_categories where organization_id=$1`, [s.organization_id])).map((r) => [r.code, r.name]));
        for (const [k, v] of DEFAULT_CATEGORIES) if (!names.has(k)) names.set(k, v);
        const sum = summarize(b.structured, names);
        b.interventions = b.interventions || sum.interventions || undefined;
        b.patientResponse = b.patientResponse || sum.response || undefined;
        b.safetyNotes = [sum.safety, b.safetyNotes].filter(Boolean).join('; ') || undefined;
        if (!b.assistanceLevel) {
          const order = ['independent', 'supervision', 'minimal', 'moderate', 'maximal', 'dependent'];
          const levels = b.structured.items.map((i) => i.assistance).filter(Boolean) as string[];
          if (levels.length) b.assistanceLevel = levels.sort((x, y) => order.indexOf(y) - order.indexOf(x))[0] as any; // the highest assistance needed
        }
        if (b.submit) {
          const miss = validateRequired(b.structured, requiredMetrics(s.risk_level, s.plan_metrics));
          if (miss.length) throw badRequest(`Для отправки нужны: ${miss.join(', ')}`, { missing: miss });
        }
        alerts = safetyAlerts(b.structured);
      }
      if (b.submit && (!b.interventions || !b.assistanceLevel || (!b.patientResponse && !b.structured))) throw badRequest('Для отправки нужны: вмешательства, реакция пациента, уровень ассистирования');
      const version = s.report_version + 1;
      await q(t, `update therapy_sessions set goals=$2, interventions=$3, patient_response=$4, assistance_level=$5, observations=$6, safety_notes=$7,
                  adverse_event=$8, family_recommendations=$9, next_plan=$10, report_status=$11, report_version=$12, reported_at=now(),
                  structured=$13, safety_alert=$14,
                  actual_end = case when $11='submitted' and actual_start is not null then coalesce(actual_end, now()) else actual_end end,
                  status = case when $11='submitted' then 'completed' else status end where id=$1`,
        [id, enc(b.goals ?? null), enc(b.interventions ?? null), enc(b.patientResponse ?? null), b.assistanceLevel ?? null, enc(b.observations ?? null), enc(b.safetyNotes ?? null),
          b.adverseEvent, enc(b.familyRecommendations ?? null), enc(b.nextPlan ?? null), b.submit ? 'submitted' : 'draft', version, b.structured ? JSON.stringify(b.structured) : null, alerts.length > 0]);
      await q(t, `insert into session_report_history(session_id, version, snapshot, author_id) values ($1,$2,$3,$4)`, [id, version, JSON.stringify(encFields(b, ['goals', 'interventions', 'patientResponse', 'observations', 'safetyNotes', 'familyRecommendations', 'nextPlan'])), c.userId]);
      if (b.submit) {
        await assertPeriodOpen(t, s.organization_id, s.service_date);
        const earned = Math.floor(s.net / s.sessions_planned) + (s.seq <= s.net % s.sessions_planned ? 1 : 0);
        const plan = await resolvePlan(t, s.organization_id, c.specialistId!, s.service_id, s.service_date);
        const acc = sessionAccrual(plan, s.payout_per_session_minor ?? 0, earned, s.minutes);
        if (acc) await q(t, `insert into accruals(specialist_id, session_id, course_id, amount_minor, kind, compensation_plan_id, service_date) values ($1,$2,$3,$4,'per_session',$5,$6) on conflict (session_id) do nothing`,
          [c.specialistId, id, s.course_id, acc.amount, acc.planId, s.service_date]);
        await q(t, `update assignments set status='active' where id=$1 and status='assigned'`, [s.assignment_id]);
        if (b.adverseEvent) await reportIncident(t, c, { patientId: s.patient_id, sessionId: id, severity: 'moderate', description: b.safetyNotes || 'Нежелательное событие отмечено в отчёте', sessionStopped: false });
        if (alerts.length) await reportIncident(t, c, { patientId: s.patient_id, sessionId: id, severity: 'moderate', description: `Сигнал безопасности: ${alerts.join('; ')}`, sessionStopped: false });
      }
      await audit(t, c, b.submit ? 'session.report.submit' : 'session.report.draft', 'therapy_session', id, { patientId: s.patient_id });
      return { ok: true, reportStatus: b.submit ? 'submitted' : 'draft', version, safetyAlerts: alerts };
    });
  });

  app.post('/pro/sessions/:id/stop', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ reason: z.string().min(3).max(2000), severity: z.enum(['moderate', 'high', 'critical']).default('high') }), req.body);
    const s = await one(db, `select ts.*, co.patient_id from therapy_sessions ts join courses co on co.id=ts.course_id where ts.id=$1 and ts.specialist_id=$2`, [id, c.specialistId]);
    if (!s) throw hidden('session');
    await tx(async (t) => {
      await q(t, `update therapy_sessions set status='stopped' where id=$1`, [id]);
      await reportIncident(t, c, { patientId: s.patient_id, sessionId: id, severity: b.severity, description: b.reason, sessionStopped: true });
    });
    return { ok: true };
  });

  app.post('/sessions/:id/confirm', async (req) => {
    const c = auth(req); requirePerm(c, 'session.confirm');
    const { id } = req.params as { id: string };
    const s = await one(db, `select ts.*, co.patient_id from therapy_sessions ts join courses co on co.id=ts.course_id where ts.id=$1 and co.organization_id=$2`, [id, c.orgId]);
    if (!s) throw hidden('session');
    if (s.report_status !== 'submitted') throw conflict('report not submitted');
    if (c.specialistId && c.specialistId === s.specialist_id) throw forbidden('нельзя подтверждать собственный отчёт');
    await q(db, `update therapy_sessions set report_status='confirmed', confirmed_by=$2, confirmed_at=now() where id=$1`, [id, c.userId]);
    await audit(db, c, 'session.report.confirm', 'therapy_session', id, { patientId: s.patient_id });
    return { ok: true };
  });

  app.get('/sessions/pending-confirmation', async (req) => {
    const c = auth(req); requirePerm(c, 'session.confirm');
    return q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.interventions, ts.patient_response, ts.assistance_level, ts.adverse_event,
                         p.full_name as patient_name, u.full_name as specialist_name
                    from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                    join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
                   where co.organization_id=$1 and ts.report_status='submitted' order by ts.scheduled_start`, [c.orgId]);
  });

  app.get('/pro/accruals', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    if (!c.specialistId) return { items: [], totalMinor: 0 };
    const items = await q(db, `select a.id, a.amount_minor, a.status, a.created_at, ts.seq, ts.scheduled_start from accruals a left join therapy_sessions ts on ts.id=a.session_id
                                where a.specialist_id=$1 order by a.created_at desc`, [c.specialistId]);
    return { items, totalMinor: items.reduce((s, x) => s + x.amount_minor, 0) };
  });

  app.get('/specialists', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.manage', 'assignment.confirm', 'finance.read');
    return q(db, `select sp.id, u.full_name, sp.profession, sp.tura_level, sp.max_risk_level, sp.districts, sp.languages, sp.quality_score, sp.max_active_courses,
                         (select count(*)::int from assignments x where x.specialist_id=sp.id and x.status in ('assigned','active')) as active_courses,
                         array(select competency_code from specialist_competencies sc where sc.specialist_id=sp.id and sc.verified_at is not null) as competencies
                    from specialists sp join users u on u.id=sp.user_id where u.organization_id=$1 order by u.full_name`, [c.orgId]);
  });
}
