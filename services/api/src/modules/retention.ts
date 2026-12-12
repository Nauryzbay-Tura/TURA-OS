/**
 * TURA Retention — end-of-course management. Signals are derived from data and turned into tasks for the
 * responsible person (idempotent: one open flag per course and kind). Renewal requires a clinical decision
 * with the patient's agreement — never automatic upselling.
 */
import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { Db, getPool, q, one, tx } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, assertPatientAccess, Ctx } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { hidden, conflict, badRequest } from '../core/errors.js';
import { moveLead } from './crm.js';

const LABEL: Record<string, string> = {
  three_left: 'Осталось 3 занятия — запланировать переоценку', one_left: 'Осталось 1 занятие — переоценка и решение',
  no_reassessment: 'Нет переоценки на завершающем этапе курса', awaiting_clinical_decision: 'Ожидает клинического решения после переоценки',
  next_course_recommended: 'Рекомендован следующий курс — обсудить с семьёй', awaiting_feedback: 'Запросить обратную связь семьи',
  completed: 'Лечение завершено — контрольный звонок через 30 дней', self_program: 'Переведён на самостоятельную программу — контроль выполнения',
};

/** Compute signals and create flags + tasks. Returns number of new flags. */
export async function scanRetention(db: Db, orgId: string, actorId: string | null): Promise<number> {
  const rows = await q(db, `
    select co.id course_id, co.patient_id, co.status, co.sessions_planned,
           (select count(*) from therapy_sessions ts where ts.course_id=co.id and ts.status='completed')::int done,
           (select count(*) from therapy_sessions ts where ts.course_id=co.id and ts.status='scheduled')::int left_sched,
           exists(select 1 from assessments a where a.course_id=co.id and a.kind='reassessment') as has_re,
           exists(select 1 from assessments a where a.course_id=co.id and a.kind='reassessment' and a.status='signed') as re_signed,
           o.decision, o.patient_agreed,
           exists(select 1 from patient_feedback f where f.course_id=co.id) as has_feedback,
           exists(select 1 from courses n where n.previous_course_id=co.id) as has_next,
           co.completed_at,
           (select l.manager_id from leads l where l.patient_id=co.patient_id order by l.created_at limit 1) manager_id,
           (select cp.responsible_physician_id from clinical_profiles cp where cp.patient_id=co.patient_id) physician_id
      from courses co left join course_outcomes o on o.course_id=co.id
     where co.organization_id=$1 and co.status <> 'cancelled'`, [orgId]);
  const want: { r: any; kind: string; who: string | null }[] = [];
  for (const r of rows) {
    const remaining = r.sessions_planned - r.done;
    const live = ['active', 'reassessment'].includes(r.status);
    if (live && remaining === 3) want.push({ r, kind: 'three_left', who: r.physician_id ?? r.manager_id });
    if (live && remaining === 1) want.push({ r, kind: 'one_left', who: r.physician_id ?? r.manager_id });
    if (live && remaining <= 1 && !r.has_re) want.push({ r, kind: 'no_reassessment', who: r.physician_id });
    if (r.re_signed && !r.decision) want.push({ r, kind: 'awaiting_clinical_decision', who: r.physician_id });
    if (r.decision === 'next_course_recommended' && !r.has_next) want.push({ r, kind: 'next_course_recommended', who: r.manager_id });
    if (r.status === 'completed' && !r.has_feedback) want.push({ r, kind: 'awaiting_feedback', who: r.manager_id });
    if (r.status === 'completed' && r.decision && ['goals_achieved', 'declined', 'referred_elsewhere'].includes(r.decision)) want.push({ r, kind: 'completed', who: r.manager_id });
    if (r.decision === 'self_program') want.push({ r, kind: 'self_program', who: r.physician_id ?? r.manager_id });
  }
  let created = 0;
  for (const w of want) {
    const exists = await one(db, `select 1 from retention_flags where course_id=$1 and kind=$2`, [w.r.course_id, w.kind]);
    if (exists) continue; // one flag per course & kind, ever (resolved flags are not re-opened)
    const task = await one(db, `insert into tasks(organization_id, title, patient_id, assignee_id, due_at, created_by) values ($1,$2,$3,$4, now() + interval '2 days', $5) returning id`,
      [orgId, LABEL[w.kind], w.r.patient_id, w.who, actorId]);
    await q(db, `insert into retention_flags(organization_id, patient_id, course_id, kind, task_id) values ($1,$2,$3,$4,$5) on conflict do nothing`, [orgId, w.r.patient_id, w.r.course_id, w.kind, task.id]);
    if (w.who) await notify(db, w.who, 'retention', LABEL[w.kind]);
    created++;
  }
  // auto-resolve flags whose condition is gone
  await q(db, `update retention_flags f set status='resolved', resolved_at=now() where f.organization_id=$1 and f.status='open' and (
      (f.kind='awaiting_clinical_decision' and exists(select 1 from course_outcomes o where o.course_id=f.course_id)) or
      (f.kind='next_course_recommended' and exists(select 1 from courses n where n.previous_course_id=f.course_id)) or
      (f.kind='awaiting_feedback' and exists(select 1 from patient_feedback pf where pf.course_id=f.course_id)) or
      (f.kind='no_reassessment' and exists(select 1 from assessments a where a.course_id=f.course_id and a.kind='reassessment')))`, [orgId]);
  return created;
}

export async function retentionRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/retention/board', async (req) => {
    const c = auth(req); requirePerm(c, 'retention.manage');
    await scanRetention(db, c.orgId, c.userId);
    const flags = await q(db, `select f.*, p.full_name as patient_name, t.assignee_id, u.full_name as assignee_name, t.done_at,
                                      (select count(*) from therapy_sessions ts where ts.course_id=f.course_id and ts.status='completed')::int sessions_done
                                 from retention_flags f join patients p on p.id=f.patient_id left join tasks t on t.id=f.task_id left join users u on u.id=t.assignee_id
                                where f.organization_id=$1 and f.status='open' order by f.created_at`, [c.orgId]);
    const groups: Record<string, any[]> = {};
    for (const f of flags) (groups[f.kind] ??= []).push({ ...f, label: LABEL[f.kind] });
    return { groups, labels: LABEL };
  });

  // Clinical decision at the end of a course (physician). Next course requires patient agreement.
  app.post('/retention/courses/:id/decision', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.sign');
    const { id } = req.params as { id: string };
    const b = parse(z.object({
      decision: z.enum(['next_course_recommended', 'self_program', 'goals_achieved', 'paused', 'declined', 'referred_elsewhere']),
      nonRenewalReason: z.enum(['price', 'result_achieved', 'health', 'hospitalization', 'moved', 'dissatisfied', 'schedule', 'other']).optional(),
      patientAgreed: z.boolean().optional(), goalsNote: z.string().max(2000).optional(),
    }), req.body);
    const co = await one(db, `select * from courses where id=$1 and organization_id=$2`, [id, c.orgId]);
    if (!co) throw hidden('course');
    await assertPatientAccess(db, c, co.patient_id, 'clinical');
    const re = await one(db, `select 1 from assessments where course_id=$1 and kind='reassessment' and status='signed'`, [id]);
    if (!re) throw conflict('Решение принимается после подписанной функциональной переоценки');
    if (b.decision !== 'next_course_recommended' && b.decision !== 'self_program' && !b.nonRenewalReason) throw badRequest('Укажите причину непродления');
    await tx(async (t) => {
      await q(t, `insert into course_outcomes(course_id, decision, non_renewal_reason, patient_agreed, goals_note, decided_by) values ($1,$2,$3,$4,$5,$6)
                  on conflict (course_id) do update set decision=excluded.decision, non_renewal_reason=excluded.non_renewal_reason, patient_agreed=excluded.patient_agreed,
                    goals_note=excluded.goals_note, decided_by=excluded.decided_by, decided_at=now()`,
        [id, b.decision, b.nonRenewalReason ?? null, b.patientAgreed ?? null, enc(b.goalsNote ?? null), c.userId]);
      if (co.lead_id) await moveLead(t, c, co.lead_id, b.decision === 'next_course_recommended' ? 'next_course_recommended' : b.decision === 'self_program' ? 'long_term' : 'course_completed');
      await audit(t, c, 'retention.decision', 'course', id, { patientId: co.patient_id, details: b });
    });
    await scanRetention(db, c.orgId, c.userId);
    return { ok: true };
  });

  app.post('/retention/flags/:id/resolve', async (req) => {
    const c = auth(req); requirePerm(c, 'retention.manage');
    const { id } = req.params as { id: string };
    const r = await q(db, `update retention_flags set status='resolved', resolved_at=now() where id=$1 and organization_id=$2 and status='open' returning task_id`, [id, c.orgId]);
    if (!r.length) throw hidden('flag');
    if (r[0].task_id) await q(db, `update tasks set done_at=coalesce(done_at, now()) where id=$1`, [r[0].task_id]);
    return { ok: true };
  });

  // Analysis of non-renewal and returns
  app.get('/retention/analytics', async (req) => {
    const c = auth(req); requirePerm(c, 'retention.manage', 'dashboard.read');
    const decisions = await q(db, `select decision, count(*)::int n from course_outcomes o join courses co on co.id=o.course_id where co.organization_id=$1 group by 1 order by n desc`, [c.orgId]);
    const reasons = await q(db, `select non_renewal_reason as reason, count(*)::int n from course_outcomes o join courses co on co.id=o.course_id
                                  where co.organization_id=$1 and non_renewal_reason is not null group by 1 order by n desc`, [c.orgId]);
    const rec = await one(db, `select count(*)::int recommended, count(*) filter (where exists (select 1 from courses n where n.previous_course_id=o.course_id))::int renewed,
                                      count(*) filter (where o.patient_agreed is false)::int patient_declined
                                 from course_outcomes o join courses co on co.id=o.course_id where co.organization_id=$1 and o.decision='next_course_recommended'`, [c.orgId]);
    const returns = await one(db, `select count(*)::int n from courses co where co.organization_id=$1 and co.status <> 'cancelled'
                                     and exists (select 1 from courses prev where prev.patient_id=co.patient_id and prev.status='completed' and prev.completed_at < co.created_at - interval '60 days')
                                     and not exists (select 1 from courses prev2 where prev2.patient_id=co.patient_id and prev2.created_at < co.created_at and prev2.completed_at > co.created_at - interval '60 days')`, [c.orgId]);
    return { decisions, nonRenewalReasons: reasons, recommendedNextCourse: rec, renewalRatePct: rec.recommended ? Math.round((rec.renewed / rec.recommended) * 1000) / 10 : null, returnsAfterBreak: returns.n,
      note: 'Возврат = новый курс после перерыва > 60 дней с момента завершения предыдущего' };
  });
}

export type { Ctx };
