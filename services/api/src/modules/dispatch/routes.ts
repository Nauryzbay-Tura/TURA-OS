import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, q, one, tx, Db } from '../../db/index.js';
import { auth, parse } from '../../app.js';
import { requirePerm, Ctx, has } from '../../core/rbac.js';
import { audit, notify } from '../../core/audit.js';
import { hidden, conflict, badRequest } from '../../core/errors.js';
import { loadCalendar, slotIssues, freeSlots, utilization, localTs, localDate, planSlots } from './planner.js';
import { scoreCandidate } from '../marketplace/matching.js';

const D = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const T = z.string().regex(/^\d{2}:\d{2}$/);
const canDispatch = (c: Ctx) => has(c, 'assignment.manage') || has(c, 'assignment.confirm');

async function orgSpecialist(db: Db, c: Ctx, id: string) {
  const s = await one(db, `select sp.*, u.full_name from specialists sp join users u on u.id=sp.user_id where sp.id=$1 and u.organization_id=$2`, [id, c.orgId]);
  if (!s) throw hidden('specialist');
  return s;
}

/** Specialists may manage only their own calendar; dispatchers manage everyone's. */
async function guardSpecialist(db: Db, c: Ctx, id: string) {
  const s = await orgSpecialist(db, c, id);
  if (!canDispatch(c) && c.specialistId !== id) throw hidden('specialist');
  return s;
}

async function loadSession(db: Db, c: Ctx, id: string) {
  const s = await one(db, `select ts.*, co.patient_id, co.organization_id, co.sessions_planned, co.status as course_status, p.district, a.required_competencies, a.risk_level, a.complexity, a.payout_per_session_minor
                             from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id left join assignments a on a.id=ts.assignment_id
                            where ts.id=$1`, [id]);
  if (!s || s.organization_id !== c.orgId) throw hidden('session');
  if (!canDispatch(c) && s.specialist_id !== c.specialistId) throw hidden('session');
  return s;
}

export async function dispatchRoutes(app: FastifyInstance) {
  const db = getPool();

  // ── Calendar: day/week/month × specialist/patient/branch/city ──
  app.get('/dispatch/calendar', async (req) => {
    const c = auth(req);
    const f = parse(z.object({ from: D, to: D, specialistId: z.string().uuid().optional(), patientId: z.string().uuid().optional(), branchId: z.string().uuid().optional(), city: z.string().max(80).optional(), district: z.string().max(80).optional() }), req.query);
    const own = !canDispatch(c);
    if (own && !c.specialistId) throw hidden('calendar');
    const params: unknown[] = [c.orgId, localTs(f.from, '00:00'), localTs(f.to, '23:59')];
    const w = [`co.organization_id=$1`, `ts.scheduled_start between $2 and $3`];
    const add = (sql: string, v: unknown) => { params.push(v); w.push(sql.replace('?', `$${params.length}`)); };
    if (own) add('ts.specialist_id=?', c.specialistId); else if (f.specialistId) add('ts.specialist_id=?', f.specialistId);
    if (f.patientId) add('co.patient_id=?', f.patientId);
    if (f.branchId) add('p.branch_id=?', f.branchId);
    if (c.branchScope) add('p.branch_id = any(?::uuid[])', c.branchScope);
    if (f.city) add('p.city=?', f.city);
    if (f.district) add('p.district=?', f.district);
    const sessions = await q(db, `select ts.id, ts.seq, ts.scheduled_start, ts.scheduled_end, ts.actual_start, ts.actual_end, ts.status, ts.report_status, ts.is_makeup,
                                         co.sessions_planned, co.id as course_id, p.id as patient_id, p.full_name as patient_name, p.district, p.city, p.address,
                                         sp.id as specialist_id, u.full_name as specialist_name, cp.risk_level
                                    from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                                    join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id left join clinical_profiles cp on cp.patient_id=p.id
                                   where ${w.join(' and ')} order by ts.scheduled_start`, params);
    const spIds = own ? [c.specialistId!] : f.specialistId ? [f.specialistId] : [...new Set(sessions.map((s) => s.specialist_id))];
    const timeOff = spIds.length ? await q(db, `select t.*, u.full_name as specialist_name from specialist_time_off t join specialists sp on sp.id=t.specialist_id join users u on u.id=sp.user_id
                                                 where t.specialist_id = any($1::uuid[]) and t.ends_at > $2 and t.starts_at < $3 order by t.starts_at`, [spIds, localTs(f.from, '00:00'), localTs(f.to, '23:59')]) : [];
    // Conflicts: same specialist overlapping or with insufficient travel time (data-quality / manual edits)
    const conflicts: { sessionId: string; issue: string }[] = [];
    for (const spId of spIds) {
      const cal = await loadCalendar(db, spId, localTs(f.from, '00:00'), localTs(f.to, '23:59'));
      for (const s of sessions.filter((x) => x.specialist_id === spId && x.status === 'scheduled')) {
        const others = { ...cal, busy: cal.busy.filter((b) => b.sessionId !== s.id) };
        for (const i of slotIssues(others, new Date(s.scheduled_start), (new Date(s.scheduled_end).getTime() - new Date(s.scheduled_start).getTime()) / 60000, s.district, s.patient_id))
          conflicts.push({ sessionId: s.id, issue: `${i.issue}: ${i.detail}` });
      }
    }
    return { from: f.from, to: f.to, sessions, timeOff, conflicts };
  });

  app.get('/dispatch/free-slots', async (req) => {
    const c = auth(req);
    const f = parse(z.object({ specialistId: z.string().uuid(), date: D, minutes: z.coerce.number().int().min(15).max(240).default(60), district: z.string().optional() }), req.query);
    await guardSpecialist(db, c, f.specialistId);
    return freeSlots(db, f.specialistId, f.date, f.minutes, 15, f.district ?? null);
  });

  // ── Working hours, time off ──
  app.get('/dispatch/specialists/:id/availability', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const s = await guardSpecialist(db, c, id);
    const hours = await q(db, `select weekday, start_time::text as start, end_time::text as end from specialist_working_hours where specialist_id=$1 order by weekday, start_time`, [id]);
    const timeOff = await q(db, `select * from specialist_time_off where specialist_id=$1 and ends_at > now() - interval '30 days' order by starts_at`, [id]);
    return { specialistId: id, name: s.full_name, travelBufferMinutes: s.travel_buffer_minutes, hours, timeOff, defaultHours: hours.length === 0 };
  });

  app.put('/dispatch/specialists/:id/working-hours', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    await guardSpecialist(db, c, id);
    const b = parse(z.object({ hours: z.array(z.object({ weekday: z.number().int().min(1).max(7), start: T, end: T })).max(21), travelBufferMinutes: z.number().int().min(0).max(180).optional() }), req.body);
    for (const h of b.hours) if (h.end <= h.start) throw badRequest('Окончание должно быть позже начала');
    await tx(async (t) => {
      await q(t, `delete from specialist_working_hours where specialist_id=$1`, [id]);
      for (const h of b.hours) await q(t, `insert into specialist_working_hours(specialist_id, weekday, start_time, end_time) values ($1,$2,$3,$4)`, [id, h.weekday, h.start, h.end]);
      if (b.travelBufferMinutes !== undefined) await q(t, `update specialists set travel_buffer_minutes=$2 where id=$1`, [id, b.travelBufferMinutes]);
      await audit(t, c, 'dispatch.hours.set', 'specialist', id, { details: b });
    });
    return { ok: true };
  });

  app.post('/dispatch/specialists/:id/time-off', async (req, reply) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    await guardSpecialist(db, c, id);
    const b = parse(z.object({ kind: z.enum(['vacation', 'day_off', 'sick', 'restriction', 'training']), startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }), note: z.string().max(500).optional() }), req.body);
    if (new Date(b.endsAt) <= new Date(b.startsAt)) throw badRequest('Окончание должно быть позже начала');
    const affected = await q(db, `select ts.id, ts.scheduled_start, p.full_name from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                                   where ts.specialist_id=$1 and ts.status='scheduled' and ts.scheduled_start < $3 and ts.scheduled_end > $2 order by ts.scheduled_start`, [id, b.startsAt, b.endsAt]);
    const r = await one(db, `insert into specialist_time_off(specialist_id, kind, starts_at, ends_at, note, created_by) values ($1,$2,$3,$4,$5,$6) returning *`, [id, b.kind, b.startsAt, b.endsAt, b.note ?? null, c.userId]);
    await audit(db, c, 'dispatch.timeoff.create', 'specialist_time_off', r.id, { details: { kind: b.kind, affected: affected.length } });
    // Existing visits inside the time-off are NOT moved automatically — they are returned for the dispatcher to reschedule/reassign.
    reply.status(201); return { ...r, affectedSessions: affected };
  });

  app.post('/dispatch/time-off/:id/delete', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const t = await one(db, `select * from specialist_time_off where id=$1`, [id]);
    if (!t) throw hidden('time-off');
    await guardSpecialist(db, c, t.specialist_id);
    await q(db, `delete from specialist_time_off where id=$1`, [id]);
    await audit(db, c, 'dispatch.timeoff.delete', 'specialist_time_off', id);
    return { ok: true };
  });

  app.put('/dispatch/travel-matrix', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.confirm', 'settings.manage');
    const b = parse(z.object({ rows: z.array(z.object({ from: z.string().min(1).max(80), to: z.string().min(1).max(80), minutes: z.number().int().min(0).max(240) })).max(500) }), req.body);
    await tx(async (t) => {
      for (const r of b.rows) await q(t, `insert into district_travel(organization_id, from_district, to_district, minutes) values ($1,$2,$3,$4)
                                          on conflict (organization_id, from_district, to_district) do update set minutes=excluded.minutes`, [c.orgId, r.from, r.to, r.minutes]);
      await audit(t, c, 'dispatch.travel.set', 'district_travel', null, { details: { rows: b.rows.length } });
    });
    return { ok: true };
  });

  app.get('/dispatch/travel-matrix', async (req) => {
    const c = auth(req);
    return q(db, `select from_district, to_district, minutes from district_travel where organization_id=$1 order by 1,2`, [c.orgId]);
  });

  // ── Session operations ──
  app.post('/dispatch/sessions/:id/reschedule', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const b = parse(z.object({ date: D, time: T, reason: z.string().min(3).max(500) }), req.body);
    return tx(async (t) => {
      const s = await loadSession(t, c, id);
      await one(t, `select id from therapy_sessions where id=$1 for update`, [id]);
      if (s.status !== 'scheduled') throw conflict('Переносить можно только запланированное занятие');
      const minutes = (new Date(s.scheduled_end).getTime() - new Date(s.scheduled_start).getTime()) / 60000;
      const start = localTs(b.date, b.time);
      if (start.getTime() < Date.now() - 3600_000) throw badRequest('Нельзя перенести в прошлое');
      const cal = await loadCalendar(t, s.specialist_id, start, start, { excludeSessionId: id });
      const issues = slotIssues(cal, start, minutes, s.district, s.patient_id);
      // same patient cannot have two visits overlapping (other specialists)
      const pClash = await one(t, `select 1 from therapy_sessions ts join courses co on co.id=ts.course_id where co.patient_id=$1 and ts.id<>$2 and ts.status='scheduled'
                                    and tstzrange(ts.scheduled_start, ts.scheduled_end) && tstzrange($3, $4)`, [s.patient_id, id, start, new Date(start.getTime() + minutes * 60000)]);
      if (issues.length || pClash) throw conflict('Время недоступно', { issues: [...issues, ...(pClash ? [{ issue: 'patient', detail: 'у пациента другое занятие' }] : [])] });
      await q(t, `update therapy_sessions set scheduled_start=$2, scheduled_end=$2::timestamptz + make_interval(mins => $3) where id=$1`, [id, start, minutes]);
      await q(t, `insert into session_changes(session_id, change, old_start, new_start, reason, changed_by) values ($1,'reschedule',$2,$3,$4,$5)`, [id, s.scheduled_start, start, b.reason, c.userId]);
      const u = await one(t, `select user_id from specialists where id=$1`, [s.specialist_id]);
      if (u.user_id !== c.userId) await notify(t, u.user_id, 'reschedule', 'Занятие перенесено', `${b.date} ${b.time}`);
      await audit(t, c, 'dispatch.session.reschedule', 'therapy_session', id, { patientId: s.patient_id, details: { from: s.scheduled_start, to: start, reason: b.reason } });
      return { ok: true, scheduledStart: start };
    });
  });

  app.post('/dispatch/sessions/:id/cancel', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const b = parse(z.object({ reason: z.string().min(3).max(500), makeUp: z.boolean().default(true) }), req.body);
    return tx(async (t) => {
      const s = await loadSession(t, c, id);
      if (s.status !== 'scheduled') throw conflict('Отменить можно только запланированное занятие');
      await q(t, `update therapy_sessions set status='cancelled', cancel_reason=$2 where id=$1`, [id, b.reason]);
      await q(t, `insert into session_changes(session_id, change, old_start, reason, changed_by) values ($1,'cancel',$2,$3,$4)`, [id, s.scheduled_start, b.reason, c.userId]);
      let makeUp: any = null;
      if (b.makeUp) {
        // Course keeps its number of sessions: add a make-up visit at the same time after the last scheduled one.
        const last = await one(t, `select max(scheduled_start) m, max(seq)::int seq from therapy_sessions where course_id=$1`, [s.course_id]);
        const time = new Date(new Date(s.scheduled_start).getTime() + 5 * 3600_000).toISOString().slice(11, 16);
        const nextDay = localDate(new Date(new Date(last.m).getTime() + 864e5));
        const minutes = (new Date(s.scheduled_end).getTime() - new Date(s.scheduled_start).getTime()) / 60000;
        const plan = await planSlots(t, { specialistId: s.specialist_id, startDate: nextDay, time, minutes, count: 1, district: s.district, patientId: s.patient_id });
        if (plan) {
          const st = localTs(plan.dates[0], time);
          makeUp = await one(t, `insert into therapy_sessions(course_id, assignment_id, specialist_id, seq, scheduled_start, scheduled_end, is_makeup)
                                 values ($1,$2,$3,$4,$5,$5::timestamptz + make_interval(mins => $6), true) returning id, scheduled_start`, [s.course_id, s.assignment_id, s.specialist_id, last.seq + 1, st, minutes]);
          await q(t, `insert into session_changes(session_id, change, new_start, reason, changed_by) values ($1,'makeup',$2,$3,$4)`, [makeUp.id, st, `взамен ${id}`, c.userId]);
        }
      }
      await audit(t, c, 'dispatch.session.cancel', 'therapy_session', id, { patientId: s.patient_id, details: { reason: b.reason, makeUp: makeUp?.id ?? null } });
      return { ok: true, makeUp, makeUpNotPlaced: b.makeUp && !makeUp };
    });
  });

  // One-off substitute for a single visit (vacation, illness). Hard clinical constraints still apply.
  app.post('/dispatch/sessions/:id/reassign', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.manage', 'assignment.confirm');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ specialistId: z.string().uuid(), reason: z.string().min(3).max(500) }), req.body);
    return tx(async (t) => {
      const s = await loadSession(t, c, id);
      if (s.status !== 'scheduled') throw conflict('Заменить можно только запланированное занятие');
      if (b.specialistId === s.specialist_id) throw badRequest('Это тот же специалист');
      const sp = await orgSpecialist(t, c, b.specialistId);
      const comps = (await q(t, `select competency_code from specialist_competencies where specialist_id=$1 and verified_at is not null and (valid_until is null or valid_until >= current_date)`, [sp.id])).map((r) => r.competency_code);
      const minutes = (new Date(s.scheduled_end).getTime() - new Date(s.scheduled_start).getTime()) / 60000;
      const cal = await loadCalendar(t, sp.id, new Date(s.scheduled_start), new Date(s.scheduled_end));
      const issues = slotIssues(cal, new Date(s.scheduled_start), minutes, s.district, s.patient_id);
      const score = scoreCandidate({ requiredCompetencies: s.required_competencies ?? [], riskLevel: s.risk_level ?? 1, complexity: s.complexity ?? 1, district: s.district, language: 'ru', patientId: s.patient_id },
        { specialistId: sp.id, name: sp.full_name, isActive: sp.is_active, maxRiskLevel: sp.max_risk_level, level: sp.tura_level, verifiedCompetencies: comps, districts: sp.districts, languages: sp.languages,
          qualityScore: Number(sp.quality_score), activeCourses: 0, maxActiveCourses: 1, treatedPatientIds: [], hasScheduleConflict: false });
      if (!score.eligible) throw conflict('Специалист не может заменить', { blockers: score.blockers, issues });
      if (issues.length) throw conflict('Время занятия недоступно для специалиста', { blockers: [], issues });
      await q(t, `update therapy_sessions set specialist_id=$2 where id=$1`, [id, sp.id]);
      await q(t, `insert into session_changes(session_id, change, old_specialist_id, new_specialist_id, reason, changed_by) values ($1,'reassign',$2,$3,$4,$5)`, [id, s.specialist_id, sp.id, b.reason, c.userId]);
      await notify(t, sp.user_id, 'substitute', 'Вам назначено замещающее занятие', new Date(s.scheduled_start).toISOString());
      await audit(t, c, 'dispatch.session.reassign', 'therapy_session', id, { patientId: s.patient_id, details: { from: s.specialist_id, to: sp.id, reason: b.reason } });
      return { ok: true };
    });
  });

  app.post('/dispatch/sessions/:id/start', async (req) => {
    const c = auth(req); requirePerm(c, 'session.report');
    const { id } = req.params as { id: string };
    // `at` — time the visit actually started, recorded on the phone while offline (T-32); bounded so it cannot be backdated far or set in the future
    const b = parse(z.object({ at: z.string().datetime({ offset: true }).optional() }), req.body ?? {});
    let at = new Date();
    if (b.at) {
      at = new Date(b.at);
      if (at.getTime() > Date.now() + 2 * 60e3 || at.getTime() < Date.now() - 24 * 3600e3) throw badRequest('Время начала визита вне допустимого диапазона (последние 24 часа)');
    }
    const r = await q(db, `update therapy_sessions set actual_start=coalesce(actual_start, $3::timestamptz) where id=$1 and specialist_id=$2 and status='scheduled'
      and (not $4::boolean or $3::timestamptz >= scheduled_start - interval '3 hours') returning actual_start`, [id, c.specialistId, at.toISOString(), !!b.at]);
    if (!r.length) throw hidden('session');
    return { ok: true, actualStart: r[0].actual_start };
  });

  app.get('/dispatch/sessions/:id/history', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    await loadSession(db, c, id);
    return q(db, `select sc.*, u.full_name as by_name from session_changes sc left join users u on u.id=sc.changed_by where session_id=$1 order by at`, [id]);
  });

  // ── Utilization & geography ──
  app.get('/dispatch/utilization', async (req) => {
    const c = auth(req);
    const f = parse(z.object({ from: D, to: D }), req.query);
    const sps = canDispatch(c)
      ? await q(db, `select sp.id, u.full_name from specialists sp join users u on u.id=sp.user_id where u.organization_id=$1 and sp.is_active order by u.full_name`, [c.orgId])
      : c.specialistId ? [{ id: c.specialistId, full_name: c.name }] : [];
    const out = [];
    for (const s of sps) out.push({ specialistId: s.id, name: s.full_name, ...(await utilization(db, s.id, f.from, f.to)) });
    return out;
  });

  app.get('/dispatch/geo', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.manage', 'assignment.confirm');
    const f = parse(z.object({ date: D }), req.query);
    return q(db, `select coalesce(p.district,'Район не указан') as district, count(*)::int sessions, count(distinct ts.specialist_id)::int specialists,
                         json_agg(json_build_object('time', to_char(ts.scheduled_start at time zone 'Asia/Almaty','HH24:MI'), 'patient', p.full_name, 'specialist', u.full_name, 'status', ts.status) order by ts.scheduled_start) as visits
                    from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id
                   where co.organization_id=$1 and ts.status <> 'cancelled' and (ts.scheduled_start at time zone 'Asia/Almaty')::date = $2::date
                   group by 1 order by sessions desc`, [c.orgId, f.date]);
  });
}
