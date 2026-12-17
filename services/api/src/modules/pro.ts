/** TURA Pro — specialist's working cabinet (mobile-first API). */
import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { getPool, q, one } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, assertPatientAccess } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { DEFAULT_CATEGORIES, requiredMetrics } from './marketplace/report.js';

export async function proRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/pro/home', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    if (!c.specialistId) return { specialist: false };
    const sp = c.specialistId;
    const today = await q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.scheduled_end, ts.actual_start, ts.status, ts.report_status, co.sessions_planned,
                                      p.id as patient_id, p.full_name as patient_name, p.district, p.address, cp.risk_level, cp.red_flags, cp.contraindications,
                                      (select tp.precautions from treatment_plans tp where tp.patient_id=p.id and tp.status='approved' order by tp.created_at desc limit 1) as precautions
                                 from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id left join clinical_profiles cp on cp.patient_id=p.id
                                where ts.specialist_id=$1 and ts.status <> 'cancelled' and (ts.scheduled_start at time zone 'Asia/Almaty')::date = (now() at time zone 'Asia/Almaty')::date
                                order by ts.scheduled_start`, [sp]);
    const next = await one(db, `select ts.id, ts.scheduled_start, p.full_name as patient_name, p.district, p.address, cp.risk_level, cp.red_flags
                                  from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id left join clinical_profiles cp on cp.patient_id=p.id
                                 where ts.specialist_id=$1 and ts.status='scheduled' and ts.scheduled_end > now() order by ts.scheduled_start limit 1`, [sp]);
    const week = await q(db, `select (ts.scheduled_start at time zone 'Asia/Almaty')::date::text as day, count(*)::int as sessions,
                                     json_agg(json_build_object('time', to_char(ts.scheduled_start at time zone 'Asia/Almaty','HH24:MI'), 'patient', p.full_name, 'district', p.district, 'id', ts.id) order by ts.scheduled_start) as items
                                from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                               where ts.specialist_id=$1 and ts.status='scheduled' and ts.scheduled_start between now() and now() + interval '7 days' group by 1 order by 1`, [sp]);
    const toReport = await q(db, `select ts.id, ts.seq, ts.scheduled_start, p.full_name as patient_name, ts.report_status
                                    from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                                   where ts.specialist_id=$1 and ts.status='scheduled' and ts.scheduled_start < now() order by ts.scheduled_start`, [sp]);
    const offers = await one(db, `select count(*)::int n from assignment_offers o join assignments a on a.id=o.assignment_id where o.specialist_id=$1 and o.status='offered' and a.status='offered'`, [sp]);
    const courses = await one(db, `select count(*)::int n from assignments where specialist_id=$1 and status in ('assigned','active')`, [sp]);
    const money = await one(db, `select
        coalesce(sum(amount_minor) filter (where date_trunc('month', coalesce(service_date, created_at::date)) = date_trunc('month', (now() at time zone 'Asia/Almaty')::date)),0)::bigint as month_accrued,
        coalesce(sum(amount_minor) filter (where status in ('accrued','approved')),0)::bigint as expected_payout,
        coalesce(sum(amount_minor) filter (where status='paid' and date_trunc('month', coalesce(service_date, created_at::date)) = date_trunc('month', (now() at time zone 'Asia/Almaty')::date)),0)::bigint as month_paid
      from accruals where specialist_id=$1 and status <> 'reversed'`, [sp]);
    const supervision = await q(db, `select id, question, status, answer, created_at from supervision_requests where specialist_id=$1 order by created_at desc limit 5`, [sp]);
    return {
      specialist: true, today, next, week, reportsDue: toReport, newOffers: offers.n, activeCourses: courses.n,
      money: { monthAccruedMinor: money.month_accrued, expectedPayoutMinor: money.expected_payout, monthPaidMinor: money.month_paid },
      warnings: today.filter((t) => (t.risk_level ?? 1) >= 2 || t.red_flags || t.precautions).map((t) => ({ sessionId: t.id, patient: t.patient_name, riskLevel: t.risk_level, redFlags: t.red_flags, precautions: t.precautions })),
      supervision,
    };
  });

  app.get('/pro/patients', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    if (!c.specialistId) return [];
    return q(db, `select p.id, p.full_name, p.district, p.address, cp.risk_level, co.id as course_id, co.sessions_planned, s.name as service_name, a.status as assignment_status,
                         (select count(*)::int from therapy_sessions ts where ts.course_id=co.id and ts.status='completed') as sessions_done,
                         (select min(ts.scheduled_start) from therapy_sessions ts where ts.course_id=co.id and ts.status='scheduled' and ts.specialist_id=$1) as next_session
                    from assignments a join courses co on co.id=a.course_id join patients p on p.id=co.patient_id join services s on s.id=co.service_id
                    left join clinical_profiles cp on cp.patient_id=p.id
                   where a.specialist_id=$1 and a.status in ('assigned','active') order by p.full_name`, [c.specialistId]);
  });

  // Report form configuration for a session: categories + which metrics are mandatory for this patient.
  app.get('/pro/sessions/:id/report-config', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    const { id } = req.params as { id: string };
    const s = await one(db, `select co.patient_id, co.organization_id, coalesce(cp.risk_level,1) risk_level,
                                    coalesce((select tp.required_metrics from treatment_plans tp where tp.patient_id=co.patient_id and tp.status='approved' order by tp.created_at desc limit 1), '{}') plan_metrics
                               from therapy_sessions ts join courses co on co.id=ts.course_id left join clinical_profiles cp on cp.patient_id=co.patient_id where ts.id=$1 and ts.specialist_id=$2`, [id, c.specialistId]);
    if (!s) return { categories: [], required: [] };
    const cats = await q(db, `select code, name from report_categories where organization_id=$1 and is_active order by position, name`, [s.organization_id]);
    // last confirmed report as a starting point (one tap "как в прошлый раз")
    const last = await one(db, `select structured, family_recommendations, next_plan from therapy_sessions ts join courses co on co.id=ts.course_id
                                 where co.patient_id=$1 and ts.specialist_id=$2 and ts.structured is not null and ts.report_status in ('submitted','confirmed') order by ts.scheduled_start desc limit 1`, [s.patient_id, c.specialistId]);
    return { categories: cats.length ? cats : DEFAULT_CATEGORIES.map(([code, name]) => ({ code, name })), required: [...requiredMetrics(s.risk_level, s.plan_metrics)], riskLevel: s.risk_level, previous: last };
  });

  app.post('/pro/supervision', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'session.report');
    if (!c.specialistId) return reply.status(404).send({ error: 'not_found' });
    const b = parse(z.object({ patientId: z.string().uuid().optional(), question: z.string().min(5).max(2000), urgency: z.enum(['normal', 'urgent']).default('normal') }), req.body);
    if (b.patientId) await assertPatientAccess(db, c, b.patientId, 'clinical');
    const r = await one(db, `insert into supervision_requests(organization_id, specialist_id, patient_id, question, urgency) values ($1,$2,$3,$4,$5) returning *`, [c.orgId, c.specialistId, b.patientId ?? null, enc(b.question), b.urgency]);
    for (const u of await q(db, `select distinct ur.user_id from user_roles ur join users u on u.id=ur.user_id where u.organization_id=$1 and ur.role_code in ('clinical_supervisor','medical_director') and ur.revoked_at is null`, [c.orgId]))
      await notify(db, u.user_id, 'supervision', b.urgency === 'urgent' ? 'СРОЧНО: запрос супервизии' : 'Запрос супервизии', b.question.slice(0, 200));
    await audit(db, c, 'supervision.request', 'supervision_request', r.id, { patientId: b.patientId ?? null });
    reply.status(201); return r;
  });
}
