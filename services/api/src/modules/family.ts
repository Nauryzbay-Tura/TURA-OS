import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { getPool, q, one } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, familyPatientIds } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { hidden } from '../core/errors.js';

/**
 * TURA Family. Only CONFIRMED data reaches the family (§12):
 *  - dynamics from SIGNED assessments only (no generated/estimated values)
 *  - recommendations from session reports confirmed by a clinical supervisor
 *  - documents approved AND explicitly marked visible_to_family
 */
export async function familyRoutes(app: FastifyInstance) {
  const db = getPool();

  async function guard(req: any) {
    const c = auth(req); requirePerm(c, 'family.portal');
    const ids = await familyPatientIds(db, c);
    return { c, ids };
  }

  app.get('/family/patients', async (req) => {
    const { ids } = await guard(req);
    if (!ids.length) return [];
    return q(db, `select id, full_name from patients where id = any($1::uuid[])`, [ids]);
  });

  app.get('/family/patients/:id', async (req) => {
    const { c, ids } = await guard(req);
    const { id } = req.params as { id: string };
    if (!ids.includes(id)) throw hidden('patient');
    const p = await one(db, `select id, full_name from patients where id=$1`, [id]);
    const courses = await q(db, `select co.id, s.name as service_name, co.status, co.sessions_planned, co.created_at, co.is_repeat,
                                       (select count(*)::int from therapy_sessions ts where ts.course_id=co.id and ts.status='completed') as sessions_done
                                  from courses co join services s on s.id=co.service_id where co.patient_id=$1 and co.status <> 'cancelled' order by co.created_at`, [id]);
    const upcoming = await q(db, `select ts.scheduled_start, ts.scheduled_end, ts.seq, u.full_name as specialist_name
                                    from therapy_sessions ts join courses co on co.id=ts.course_id join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
                                   where co.patient_id=$1 and ts.status='scheduled' and ts.scheduled_end >= now() order by ts.scheduled_start limit 20`, [id]);
    const specialists = await q(db, `select distinct u.full_name, sp.profession from assignments a join courses co on co.id=a.course_id
                                       join specialists sp on sp.id=a.specialist_id join users u on u.id=sp.user_id
                                      where co.patient_id=$1 and a.status in ('assigned','active','completed')`, [id]);
    const goals = await q(db, `select horizon, text, target, status from rehab_goals where patient_id=$1 and status <> 'revised' order by created_at`, [id]);
    const dynamics = await q(db, `select a.template_code, t.name, t.schema->>'unit' as unit, (t.schema->>'higherIsBetter')::boolean as higher_is_better,
                                         a.kind, a.total, a.signed_at
                                    from assessments a join assessment_templates t on t.code=a.template_code
                                   where a.patient_id=$1 and a.status='signed' and a.total is not null order by a.signed_at`, [id]);
    const recommendations = await q(db, `select ts.seq, ts.scheduled_start, ts.family_recommendations from therapy_sessions ts join courses co on co.id=ts.course_id
                                           where co.patient_id=$1 and ts.report_status='confirmed' and ts.family_recommendations is not null order by ts.scheduled_start desc limit 20`, [id]);
    const documents = await q(db, `select id, kind, title, approved_at from documents where patient_id=$1 and status='approved' and visible_to_family order by approved_at`, [id]);
    const invoices = await q(db, `select i.number, i.amount_minor, i.status, i.issued_at,
                                         coalesce((select sum(amount_minor) from payments where invoice_id=i.id and status='confirmed'),0)::bigint paid_minor
                                    from invoices i where i.patient_id=$1 and i.status <> 'cancelled' order by i.issued_at`, [id]);
    // Per-scale dynamics — only SIGNED measurements; one measurement = baseline only (no "improvement" claims).
    const byScale = new Map<string, any[]>();
    for (const d of dynamics) byScale.set(d.template_code, [...(byScale.get(d.template_code) ?? []), d]);
    const scales = [...byScale.values()].map((arr) => {
      const first = arr[0], last = arr[arr.length - 1];
      const single = arr.length === 1;
      const change = single ? null : Number(last.total) - Number(first.total);
      const direction = single || change === 0 ? (single ? 'baseline_only' : 'no_change') : ((change! > 0) === first.higher_is_better ? 'improved' : 'worse');
      return { code: first.template_code, name: first.name, unit: first.unit, higherIsBetter: first.higher_is_better, singleMeasurement: single,
        baseline: { value: Number(first.total), date: first.signed_at }, current: single ? null : { value: Number(last.total), date: last.signed_at },
        absoluteChange: change, direction, series: arr.map((a) => ({ date: a.signed_at, value: Number(a.total), kind: a.kind })) };
    });
    const bal = await one(db, `select coalesce(sum(due_minor),0)::bigint due, coalesce(sum(paid_minor),0)::bigint paid,
                                      coalesce(sum(greatest(delivered_minor - paid_minor,0)),0)::bigint debt_delivered,
                                      coalesce(sum(greatest(due_minor - greatest(delivered_minor, paid_minor),0)) filter (where status not in ('cancelled','completed')),0)::bigint upcoming
                                 from v_course_balance where patient_id=$1`, [id]);
    const next = upcoming[0] ?? null;
    const achievements = goals.filter((g: any) => g.status === 'achieved');
    const homeTasks = recommendations.length ? [...new Set(recommendations.map((r: any) => r.family_recommendations))].slice(0, 5) : [];
    const notifications = await q(db, `select title, body, created_at from notifications where user_id=$1 order by created_at desc limit 5`, [c.userId]);
    await audit(db, c, 'family.view', 'patient', id, { patientId: id });
    return { patient: p, courses, upcoming, next, specialists, goals, achievements, dynamics, scales, recommendations, homeTasks, documents, invoices, notifications,
      payments: { totalDueMinor: bal.due, paidMinor: bal.paid, debtForDeliveredMinor: bal.debt_delivered, upcomingMinor: bal.upcoming } };
  });

  app.get('/family/documents/:docId', async (req) => {
    const { c, ids } = await guard(req);
    const { docId } = req.params as { docId: string };
    const d = await one(db, `select id, patient_id, title, body_md, approved_at from documents where id=$1 and status='approved' and visible_to_family`, [docId]);
    if (!d || !ids.includes(d.patient_id)) throw hidden('document');
    await audit(db, c, 'family.document.read', 'document', docId, { patientId: d.patient_id });
    return d;
  });

  app.post('/family/patients/:id/feedback', async (req, reply) => {
    const { c, ids } = await guard(req);
    const { id } = req.params as { id: string };
    if (!ids.includes(id)) throw hidden('patient');
    const b = parse(z.object({ courseId: z.string().uuid().optional(), rating: z.number().int().min(1).max(5), text: z.string().max(2000).optional() }), req.body);
    const co = b.courseId ? await one(db, `select co.id, (select a.specialist_id from assignments a where a.course_id=co.id and a.status in ('assigned','active','completed') order by a.created_at desc limit 1) sp
                                             from courses co where co.id=$1 and co.patient_id=$2`, [b.courseId, id]) : null;
    if (b.courseId && !co) throw hidden('course');
    const r = await one(db, `insert into patient_feedback(patient_id, course_id, specialist_id, rating, text, author_id) values ($1,$2,$3,$4,$5,$6) returning id`, [id, co?.id ?? null, co?.sp ?? null, b.rating, enc(b.text ?? null), c.userId]);
    await audit(db, c, 'family.feedback', 'patient_feedback', r.id, { patientId: id, details: { rating: b.rating } });
    reply.status(201); return { ok: true };
  });

  // Feedback / requests to coordinator (consultation, specialist change, question)
  app.post('/family/patients/:id/requests', async (req, reply) => {
    const { c, ids } = await guard(req);
    const { id } = req.params as { id: string };
    if (!ids.includes(id)) throw hidden('patient');
    const b = parse(z.object({ kind: z.enum(['consultation', 'replace_specialist', 'feedback', 'question']), text: z.string().min(2).max(2000) }), req.body);
    const labels = { consultation: 'Запрос консультации', replace_specialist: 'Запрос замены специалиста', feedback: 'Обратная связь', question: 'Вопрос координатору' };
    const lead = await one(db, `select manager_id from leads where patient_id=$1 order by created_at limit 1`, [id]);
    const task = await one(db, `insert into tasks(organization_id, title, patient_id, assignee_id, due_at, created_by)
                                values ($1,$2,$3,$4, now() + interval '1 day', $5) returning id`,
      [c.orgId, `${labels[b.kind]}: ${b.text.slice(0, 200)}`, id, lead?.manager_id ?? null, c.userId]);
    if (lead?.manager_id) await notify(db, lead.manager_id, 'family_request', labels[b.kind], b.text.slice(0, 300));
    await audit(db, c, 'family.request', 'task', task.id, { patientId: id, details: { kind: b.kind } });
    reply.status(201); return { ok: true, taskId: task.id };
  });
}
