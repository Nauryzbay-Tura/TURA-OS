/**
 * TURA Quality — medical director's workspace and a TRANSPARENT specialist quality profile.
 * No single opaque score: each dimension is shown with its numerator, denominator and an "insufficient data" flag.
 */
import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { getPool, q, one } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm } from '../core/rbac.js';
import { audit } from '../core/audit.js';
import { hidden } from '../core/errors.js';

const MIN_N = 10; // minimum observations before a rate is shown as meaningful

const rate = (num: number, den: number, minN = MIN_N) => ({ numerator: num, denominator: den, pct: den ? Math.round((num / den) * 1000) / 10 : null, sufficient: den >= minN });

export async function qualityRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/quality/overview', async (req) => {
    const c = auth(req); requirePerm(c, 'quality.read');
    const o = c.orgId;
    const [reports, overdueRe, noBaseline, highRisk, incidents, complaints, supervision, competency, docAudit, staleGoals, lateReports] = await Promise.all([
      q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.safety_alert, ts.adverse_event, p.full_name patient, u.full_name specialist
               from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
              where co.organization_id=$1 and ts.report_status='submitted' order by ts.safety_alert desc, ts.scheduled_start limit 100`, [o]),
      q(db, `select co.id course_id, p.full_name patient, co.sessions_planned, (select count(*) from therapy_sessions ts where ts.course_id=co.id and ts.status='completed')::int done
               from courses co join patients p on p.id=co.patient_id
              where co.organization_id=$1 and co.status in ('active','reassessment')
                and (select count(*) from therapy_sessions ts where ts.course_id=co.id and ts.status='completed') >= co.sessions_planned - 1
                and not exists (select 1 from assessments a where a.course_id=co.id and a.kind='reassessment' and a.status='signed')`, [o]),
      q(db, `select co.id course_id, p.full_name patient from courses co join patients p on p.id=co.patient_id
              where co.organization_id=$1 and co.status in ('active','reassessment')
                and not exists (select 1 from assessments a where a.patient_id=co.patient_id and a.kind='baseline' and a.status='signed')`, [o]),
      q(db, `select p.id, p.full_name, cp.risk_level, cp.red_flags from clinical_profiles cp join patients p on p.id=cp.patient_id
              where p.organization_id=$1 and cp.risk_level >= 2 and exists (select 1 from courses co where co.patient_id=p.id and co.status in ('active','reassessment','planned'))`, [o]),
      q(db, `select i.*, p.full_name patient from incidents i join patients p on p.id=i.patient_id where p.organization_id=$1 and i.status='open' order by case i.severity when 'critical' then 0 when 'high' then 1 when 'moderate' then 2 else 3 end, i.created_at`, [o]),
      q(db, `select f.id, f.rating, f.text, f.created_at, p.full_name patient from patient_feedback f join patients p on p.id=f.patient_id where p.organization_id=$1 and f.rating <= 2 order by f.created_at desc limit 50`, [o]),
      q(db, `select s.*, u.full_name specialist, p.full_name patient from supervision_requests s join specialists sp on sp.id=s.specialist_id join users u on u.id=sp.user_id left join patients p on p.id=s.patient_id
              where s.organization_id=$1 and s.status='open' order by (s.urgency='urgent') desc, s.created_at`, [o]),
      q(db, `select sc.specialist_id, sc.competency_code, co.name, sc.requested_at, sc.note, u.full_name specialist from specialist_competencies sc join competencies co on co.code=sc.competency_code
               join specialists sp on sp.id=sc.specialist_id join users u on u.id=sp.user_id where u.organization_id=$1 and sc.verified_at is null order by sc.requested_at`, [o]),
      // documentation audit: risk ≥2 sessions reported without vitals in the structured block
      q(db, `select ts.id, ts.scheduled_start, p.full_name patient, u.full_name specialist from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
               join clinical_profiles cp on cp.patient_id=p.id join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
              where co.organization_id=$1 and cp.risk_level >= 2 and ts.report_status in ('submitted','confirmed')
                and (ts.structured is null or ts.structured->'bpBefore' is null) order by ts.scheduled_start desc limit 100`, [o]),
      q(db, `select g.id, g.text, g.review_date, p.full_name patient from rehab_goals g join patients p on p.id=g.patient_id
              where p.organization_id=$1 and g.status='active' and g.review_date < current_date order by g.review_date`, [o]),
      q(db, `select ts.id, ts.scheduled_start, p.full_name patient, u.full_name specialist from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
               join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
              where co.organization_id=$1 and ts.status='scheduled' and ts.scheduled_end < now() - interval '24 hours' order by ts.scheduled_start`, [o]),
    ]);
    return { reportsAwaitingConfirmation: reports, overdueReassessments: overdueRe, missingBaseline: noBaseline, highRiskPatients: highRisk, openIncidents: incidents,
      complaints, supervisionRequests: supervision, competencyRequests: competency, documentationGaps: docAudit, goalsPastReview: staleGoals, reportsOverdue24h: lateReports };
  });

  app.post('/quality/supervision/:id/answer', async (req) => {
    const c = auth(req); requirePerm(c, 'quality.read');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ answer: z.string().min(2).max(4000), close: z.boolean().default(true) }), req.body);
    const r = await q(db, `update supervision_requests set answer=$3, answered_by=$4, answered_at=now(), status=$5 where id=$1 and organization_id=$2 returning specialist_id, patient_id`,
      [id, c.orgId, enc(b.answer), c.userId, b.close ? 'closed' : 'answered']);
    if (!r.length) throw hidden('request');
    await audit(db, c, 'supervision.answer', 'supervision_request', id, { patientId: r[0].patient_id });
    return { ok: true };
  });

  // Plan change history for a patient
  app.get('/quality/patients/:id/plan-history', async (req) => {
    const c = auth(req); requirePerm(c, 'quality.read');
    const { id } = req.params as { id: string };
    const p = await one(db, `select 1 from patients where id=$1 and organization_id=$2`, [id, c.orgId]);
    if (!p) throw hidden('patient');
    return q(db, `select tp.id, tp.version, tp.status, tp.summary, tp.change_reason, tp.created_at, ua.full_name author, ub.full_name approved_by
                    from treatment_plans tp join users ua on ua.id=tp.author_id left join users ub on ub.id=tp.approved_by where tp.patient_id=$1 order by tp.created_at`, [id]);
  });

  /**
   * Specialist quality profile over a period. Dimensions (each with n and sufficiency):
   *  documentation — reports submitted within 24 h of the visit; required vitals present for risk ≥ 2
   *  safety        — incidents and safety alerts per 100 sessions (lower is better; not a penalty by itself — context matters)
   *  schedule      — sessions started within 15 min of plan (where start was recorded); cancellations initiated by the specialist
   *  feedback      — mean family rating (n)
   *  complexity    — mean risk level and share of complexity ≥ 2 (context for all other numbers)
   *  outcomes      — courses with a signed reassessment; goals achieved on completed courses
   */
  app.get('/quality/specialists', async (req) => {
    const c = auth(req); requirePerm(c, 'quality.read');
    const f = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10)), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(new Date().toISOString().slice(0, 10)) }), req.query);
    const sps = await q(db, `select sp.id, u.full_name, sp.tura_level, sp.quality_score from specialists sp join users u on u.id=sp.user_id where u.organization_id=$1 order by u.full_name`, [c.orgId]);
    const out = [];
    for (const s of sps) {
      const P = [s.id, f.from, f.to];
      const d = await one(db, `select count(*) filter (where ts.status='completed')::int done,
          count(*) filter (where ts.status='completed' and ts.reported_at <= ts.scheduled_end + interval '24 hours')::int on_time,
          count(*) filter (where ts.status='completed' and coalesce(cp.risk_level,1) >= 2)::int risky,
          count(*) filter (where ts.status='completed' and coalesce(cp.risk_level,1) >= 2 and ts.structured->'bpBefore' is not null)::int risky_with_vitals,
          count(*) filter (where ts.safety_alert)::int alerts, count(*) filter (where ts.adverse_event)::int adverse,
          count(*) filter (where ts.actual_start is not null)::int started_recorded,
          count(*) filter (where ts.actual_start is not null and abs(extract(epoch from ts.actual_start - ts.scheduled_start)) <= 900)::int on_time_start,
          coalesce(avg(coalesce(cp.risk_level,1)) filter (where ts.status='completed'),0)::numeric(3,2) avg_risk
        from therapy_sessions ts join courses co on co.id=ts.course_id left join clinical_profiles cp on cp.patient_id=co.patient_id
        where ts.specialist_id=$1 and (ts.scheduled_start at time zone 'Asia/Almaty')::date between $2 and $3`, P);
      const inc = await one(db, `select count(*)::int n from incidents i join therapy_sessions ts on ts.id=i.session_id where ts.specialist_id=$1 and (i.created_at at time zone 'Asia/Almaty')::date between $2 and $3`, P);
      const cancels = await one(db, `select count(*)::int n from session_changes sc join therapy_sessions ts on ts.id=sc.session_id join specialists sp on sp.id=ts.specialist_id
                                      where sc.change='cancel' and sp.id=$1 and sc.changed_by=sp.user_id and (sc.at at time zone 'Asia/Almaty')::date between $2 and $3`, P);
      const fb = await one(db, `select count(*)::int n, avg(rating)::numeric(3,2) avg from patient_feedback where specialist_id=$1 and (created_at at time zone 'Asia/Almaty')::date between $2 and $3`, P);
      const oc = await one(db, `select count(distinct co.id)::int courses,
            count(distinct co.id) filter (where exists (select 1 from assessments a where a.course_id=co.id and a.kind='reassessment' and a.status='signed'))::int reassessed,
            (select count(*) from rehab_goals g where g.course_id = any(array_agg(co.id)) and g.status='achieved')::int goals_achieved,
            (select count(*) from rehab_goals g where g.course_id = any(array_agg(co.id)))::int goals_total
          from assignments a join courses co on co.id=a.course_id where a.specialist_id=$1 and co.status='completed' and (co.completed_at at time zone 'Asia/Almaty')::date between $2 and $3`, P);
      out.push({
        specialistId: s.id, name: s.full_name, level: s.tura_level, manualQualityScore: Number(s.quality_score),
        sessionsDelivered: d.done,
        documentation: { reportedWithin24h: rate(d.on_time, d.done), vitalsForRiskPatients: rate(d.risky_with_vitals, d.risky, 5) },
        safety: { incidents: inc.n, safetyAlerts: d.alerts, adverseEvents: d.adverse, per100Sessions: d.done ? Math.round(((inc.n) / d.done) * 1000) / 10 : null, sufficient: d.done >= 30,
          note: 'Число инцидентов само по себе не оценка: сообщение об инциденте — признак добросовестности. Интерпретировать с учётом сложности.' },
        schedule: { startedOnTime: rate(d.on_time_start, d.started_recorded), cancellationsBySpecialist: cancels.n },
        feedback: { n: fb.n, average: fb.avg === null ? null : Number(fb.avg), sufficient: fb.n >= 5 },
        complexity: { averageRisk: Number(d.avg_risk) },
        outcomes: { completedCourses: oc.courses, withSignedReassessment: rate(oc.reassessed, oc.courses, 3), goalsAchieved: rate(oc.goals_achieved, oc.goals_total, 5) },
        dataSufficient: d.done >= MIN_N,
      });
    }
    return { period: f, minObservations: MIN_N, specialists: out,
      method: 'Сводный балл не рассчитывается. Каждое измерение показано отдельно с числителем и знаменателем; при недостатке наблюдений — «недостаточно данных».' };
  });
}
