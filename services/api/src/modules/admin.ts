import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, q, one, tx } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, ROLE_MATRIX, has } from '../core/rbac.js';
import { audit } from '../core/audit.js';
import { hashPassword, revokeAllUserSessions } from '../core/auth.js';
import { badRequest, hidden } from '../core/errors.js';
import { periodMetrics, stateMetrics, cac, ltv, conversions } from './analytics.js';
import { assertOrgBranch } from '../core/guards.js';
import { checkPassword } from '../core/crypto.js';

export async function adminRoutes(app: FastifyInstance) {
  const db = getPool();

  // Step 21: owner dashboard. Finance blocks are included only with finance.read.
  app.get('/admin/dashboard', async (req) => {
    const c = auth(req); requirePerm(c, 'dashboard.read');
    const qs = parse(z.object({ from: z.string().optional(), to: z.string().optional() }), req.query);
    const from = qs.from ?? new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
    const to = qs.to ?? new Date(Date.now() + 365 * 86400e3).toISOString().slice(0, 10);
    const o = c.orgId;
    const ops = await one(db, `
      select
        (select count(*)::int from leads where organization_id=$1 and merged_into_id is null and created_at::date between $2 and $3) as new_leads,
        (select count(distinct lead_id)::int from consultations co join leads l on l.id=co.lead_id where l.organization_id=$1 and l.created_at::date between $2 and $3) as leads_with_consultation,
        (select count(distinct l.id)::int from leads l join courses co on co.lead_id=l.id where l.organization_id=$1 and l.created_at::date between $2 and $3 and co.status <> 'cancelled') as leads_with_course,
        (select count(distinct patient_id)::int from courses where organization_id=$1 and status in ('active','reassessment')) as active_patients,
        (select count(*)::int from courses where organization_id=$1 and status in ('active','reassessment')) as active_courses,
        (select count(*)::int from courses where organization_id=$1 and is_repeat and status <> 'cancelled') as repeat_courses,
        (select count(*)::int from tasks where organization_id=$1 and done_at is null and due_at < now()) as overdue_tasks,
        (select count(*)::int from incidents i join patients p on p.id=i.patient_id where p.organization_id=$1 and i.status='open') as open_incidents,
        (select count(*)::int from therapy_sessions ts join courses co on co.id=ts.course_id where co.organization_id=$1 and ts.report_status='submitted') as reports_pending_confirmation,
        (select count(*)::int from assignments a join courses co on co.id=a.course_id where co.organization_id=$1 and a.status in ('created','clinically_reviewed','offered','accepted')) as assignments_open`,
      [o, from, to]);
    const capacity = await one(db, `select coalesce(sum(sp.max_active_courses),0)::int as capacity,
                                          coalesce(sum((select count(*) from assignments x where x.specialist_id=sp.id and x.status in ('assigned','active'))),0)::int as used
                                     from specialists sp join users u on u.id=sp.user_id where u.organization_id=$1 and sp.is_active`, [o]);
    // A-13: one row per lead (no duplication by multiple courses); courses/value via correlated subqueries
    const bySource = await q(db, `select coalesce(s.name, 'Не указан') as source, count(l.id)::int as leads,
                                         count(l.id) filter (where exists (select 1 from courses co where (co.lead_id=l.id or co.patient_id=l.patient_id) and co.status <> 'cancelled'))::int as converted,
                                         coalesce(sum((select sum(co.price_minor - co.discount_minor) from courses co where co.lead_id=l.id and co.status <> 'cancelled')),0)::bigint as course_value_minor
                                    from leads l left join lead_sources s on s.id=l.source_id
                                   where l.organization_id=$1 and l.merged_into_id is null and (l.created_at at time zone 'Asia/Almaty')::date between $2 and $3
                                   group by 1 order by leads desc`, [o, from, to]);
    const funnel = await q(db, `select ps.code, ps.name, count(l.id)::int as n from pipeline_stages ps
                                  left join leads l on l.stage_code=ps.code and l.organization_id=ps.organization_id and l.merged_into_id is null
                                 where ps.organization_id=$1 group by ps.code, ps.name, ps.position order by ps.position`, [o]);
    const load = await q(db, `select u.full_name, sp.max_active_courses,
                                     (select count(*)::int from assignments x where x.specialist_id=sp.id and x.status in ('assigned','active')) as active,
                                     (select count(*)::int from therapy_sessions ts where ts.specialist_id=sp.id and ts.status='completed' and ts.scheduled_start::date between $2 and $3) as sessions_done
                                from specialists sp join users u on u.id=sp.user_id where u.organization_id=$1 and sp.is_active order by u.full_name`, [o, from, to]);
    const quality = await one(db, `select
        (select count(*)::int from assessments a join patients p on p.id=a.patient_id where p.organization_id=$1 and a.kind='reassessment' and a.status='signed') as reassessments_signed,
        (select count(*)::int from rehab_goals g join patients p on p.id=g.patient_id where p.organization_id=$1 and g.status='achieved') as goals_achieved,
        (select count(*)::int from rehab_goals g join patients p on p.id=g.patient_id where p.organization_id=$1) as goals_total`, [o]);
    const conv = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
    const result: any = {
      period: { from, to },
      operations: { ...ops, conversion_to_consultation_pct: conv(ops.leads_with_consultation, ops.new_leads), conversion_to_course_pct: conv(ops.leads_with_course, ops.new_leads) },
      capacity: { ...capacity, free: capacity.capacity - capacity.used, utilization_pct: conv(capacity.used, capacity.capacity) },
      bySource, funnel, specialistLoad: load, quality,
    };
    result.conversions = await conversions(db, o, { from, to });
    if (has(c, 'finance.read')) {
      const f = { from, to };
      result.finance = await periodMetrics(db, o, f);
      result.state = await stateMetrics(db, o, {});
      const [cc, lt] = await Promise.all([cac(db, o, f), ltv(db, o, f)]);
      result.unitEconomics = { cac: cc.blended, cacBySource: cc.bySource, ltv: lt,
        ltvToCac: cc.blended.cacMinor && lt.sufficient ? Math.round((lt.contributionLtvMinor / cc.blended.cacMinor) * 10) / 10 : null,
        note: 'LTV/CAC считается по Contribution LTV и только при достаточном числе наблюдений. Определения — docs/METRICS.md' };
    }
    return result;
  });

  app.get('/admin/settings', async (req) => {
    const c = auth(req); requirePerm(c, 'settings.manage', 'dashboard.read');
    return q(db, `select key, value, updated_at from settings where organization_id=$1 order by key`, [c.orgId]);
  });

  app.put('/admin/settings/:key', async (req) => {
    const c = auth(req); requirePerm(c, 'settings.manage');
    const { key } = req.params as { key: string };
    const allowed = ['matching.weights', 'finance.default_payout_model', 'ui.locales', 'marketplace.offer_top_n', 'security.mfa_required_for_privileged'];
    if (key === 'security.mfa_required_for_privileged' && !c.roles.includes('owner')) throw badRequest('only owner can change MFA policy');
    if (!allowed.includes(key)) throw badRequest('unknown setting');
    const b = parse(z.object({ value: z.any() }), req.body);
    if (key === 'matching.weights') {
      parse(z.object({ competence: z.number().min(0), quality: z.number().min(0), geography: z.number().min(0), availability: z.number().min(0), continuity: z.number().min(0) }), b.value);
    }
    await q(db, `insert into settings(organization_id, key, value, updated_by) values ($1,$2,$3,$4)
                 on conflict (organization_id, key) do update set value=excluded.value, updated_by=excluded.updated_by, updated_at=now()`, [c.orgId, key, JSON.stringify(b.value), c.userId]);
    await audit(db, c, 'settings.update', 'settings', key, { details: { value: b.value } });
    return { ok: true };
  });

  // Prices are configurable without code changes (§2).
  app.get('/admin/services', async (req) => {
    const c = auth(req);
    return q(db, `select * from services where organization_id=$1 order by kind, code`, [c.orgId]);
  });

  app.put('/admin/services/:code', async (req) => {
    const c = auth(req); requirePerm(c, 'settings.manage');
    const { code } = req.params as { code: string };
    const b = parse(z.object({ name: z.string().optional(), priceMinor: z.number().int().min(0).optional(), defaultPayoutPerSessionMinor: z.number().int().min(0).optional(), sessionsCount: z.number().int().min(1).optional(), isActive: z.boolean().optional() }), req.body);
    const r = await q(db, `update services set name=coalesce($3,name), price_minor=coalesce($4,price_minor), default_payout_per_session_minor=coalesce($5,default_payout_per_session_minor),
                           sessions_count=coalesce($6,sessions_count), is_active=coalesce($7,is_active) where organization_id=$1 and code=$2 returning *`,
      [c.orgId, code, b.name ?? null, b.priceMinor ?? null, b.defaultPayoutPerSessionMinor ?? null, b.sessionsCount ?? null, b.isActive ?? null]);
    if (!r.length) throw hidden('service');
    await audit(db, c, 'service.update', 'service', code, { details: b });
    return r[0];
  });

  app.get('/admin/users', async (req) => {
    const c = auth(req); requirePerm(c, 'users.manage');
    return q(db, `select u.id, u.full_name, u.email, u.is_active, u.mfa_enabled,
                         coalesce(json_agg(json_build_object('role', ur.role_code, 'branch', ur.branch_id, 'validUntil', ur.valid_until)) filter (where ur.id is not null), '[]') as roles
                    from users u left join user_roles ur on ur.user_id=u.id and ur.revoked_at is null
                   where u.organization_id=$1 group by u.id order by u.full_name`, [c.orgId]);
  });

  app.post('/admin/users', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'users.manage');
    const b = parse(z.object({ fullName: z.string().min(1), email: z.string().email(), password: z.string().min(1).max(200), roles: z.array(z.object({ role: z.string(), branchId: z.string().uuid().optional(), validUntil: z.string().datetime().optional() })).min(1) }), req.body);
    const pwErr = checkPassword(b.password, b.email); if (pwErr) throw badRequest(pwErr);
    for (const r of b.roles) {
      if (!ROLE_MATRIX[r.role]) throw badRequest(`unknown role ${r.role}`);
      // Only the owner may grant owner/super_admin.
      if (['owner', 'super_admin'].includes(r.role) && !c.roles.includes('owner')) throw badRequest('only owner can grant this role');
      await assertOrgBranch(db, c, r.branchId);
    }
    const u = await tx(async (t) => {
      const u = await one(t, `insert into users(organization_id, email, full_name, password_hash, must_change_password) values ($1,$2,$3,$4,true) returning id, email, full_name`, [c.orgId, b.email, b.fullName, await hashPassword(b.password)]);
      for (const r of b.roles) await q(t, `insert into user_roles(user_id, role_code, branch_id, valid_until, granted_by) values ($1,$2,$3,$4,$5)`, [u.id, r.role, r.branchId ?? null, r.validUntil ?? null, c.userId]);
      await audit(t, c, 'user.create', 'user', u.id, { details: { roles: b.roles } });
      return u;
    });
    reply.status(201); return u;
  });

  app.post('/admin/users/:id/deactivate', async (req) => {
    const c = auth(req); requirePerm(c, 'users.manage');
    const { id } = req.params as { id: string };
    const r = await q(db, `update users set is_active=false where id=$1 and organization_id=$2 returning id`, [id, c.orgId]);
    if (!r.length) throw hidden('user');
    await revokeAllUserSessions(db, id);
    await q(db, `update user_roles set revoked_at=now() where user_id=$1 and revoked_at is null`, [id]);
    await audit(db, c, 'user.deactivate', 'user', id);
    return { ok: true };
  });

  app.get('/admin/audit', async (req) => {
    const c = auth(req); requirePerm(c, 'audit.read');
    const qs = parse(z.object({ patientId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }), req.query);
    return q(db, `select a.*, u.full_name as actor_name from audit_log a left join users u on u.id=a.actor_id
                   where a.organization_id=$1 ${qs.patientId ? 'and a.patient_id=$3' : ''} order by a.id desc limit $2`,
      qs.patientId ? [c.orgId, qs.limit, qs.patientId] : [c.orgId, qs.limit]);
  });

  app.get('/notifications', async (req) => {
    const c = auth(req);
    return q(db, `select * from notifications where user_id=$1 order by created_at desc limit 50`, [c.userId]);
  });

  app.post('/notifications/read-all', async (req) => {
    const c = auth(req);
    await q(db, `update notifications set read_at=now() where user_id=$1 and read_at is null`, [c.userId]);
    return { ok: true };
  });

  app.get('/admin/physicians', async (req) => {
    const c = auth(req); requirePerm(c, 'lead.write', 'clinical.write');
    return q(db, `select distinct u.id, u.full_name from users u join user_roles r on r.user_id=u.id and r.revoked_at is null
                   where u.organization_id=$1 and u.is_active and r.role_code in ('physician','medical_director') order by u.full_name`, [c.orgId]);
  });
}
