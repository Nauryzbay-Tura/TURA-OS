/**
 * TURA Partner — partner units (regional/partner teams) with a distributable-profit model.
 * The partner's share is a share of DISTRIBUTABLE PROFIT of the unit (after direct costs, own opex, allocated shared
 * costs and reserve) — never a share of turnover, and unrelated to legal ownership of the company.
 */
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Db, getPool, q, one, tx } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm } from '../core/rbac.js';
import { audit } from '../core/audit.js';
import { hidden, conflict, badRequest } from '../core/errors.js';
import { assertOrgUser } from '../core/guards.js';
import { profitCenterPnL } from './analytics.js';
import { mulDiv } from '../core/money.js';

export async function computeUnitResult(db: Db, orgId: string, pcId: string, period: string) {
  const from = `${period}-01`;
  const end = new Date(from + 'T00:00:00Z'); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  const to = end.toISOString().slice(0, 10);
  const pnl = await profitCenterPnL(db, orgId, from, to);
  const row: any = pnl.centers.find((x: any) => x.profitCenter.id === pcId);
  if (!row) throw hidden('profit center');
  const ag = await one(db, `select * from unit_agreements where profit_center_id=$1 and valid_from <= $2::date and (valid_to is null or valid_to >= $2::date) order by valid_from desc limit 1`, [pcId, to]);
  const shared = ag && !ag.include_shared_costs ? 0 : row.allocatedSharedCostMinor;
  const beforeReserve = row.grossMarginMinor - row.directOpexMinor - shared;
  const reserve = ag && beforeReserve > 0 ? mulDiv(beforeReserve, ag.reserve_bp, 10000) : 0;
  const distributable = Math.max(0, beforeReserve - reserve);
  const partnerShare = ag ? mulDiv(distributable, ag.share_bp, 10000) : 0;
  return {
    period, profitCenterId: pcId, name: row.profitCenter.name, agreementId: ag?.id ?? null,
    earnedRevenueMinor: row.earnedRevenueMinor, directCostMinor: row.directCostMinor, grossMarginMinor: row.grossMarginMinor,
    directOpexMinor: row.directOpexMinor, allocatedSharedCostMinor: shared, profitBeforeReserveMinor: beforeReserve, reserveMinor: reserve,
    distributableProfitMinor: distributable, partnerShareBp: ag?.share_bp ?? null, partnerShareMinor: partnerShare,
    lossCarriedNote: beforeReserve < 0 ? 'Убыток периода: распределения нет. Перенос убытка — по условиям соглашения (вручную).' : null,
    note: 'Доля партнёра считается от распределяемой прибыли подразделения, не от оборота и не связана с долей владения компанией. Оплата личной клинической работы партнёра — отдельно, через начисления за занятия.',
  };
}

export async function partnerUnitRoutes(app: FastifyInstance) {
  const db = getPool();

  app.post('/partner-units', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'settings.manage');
    if (!c.roles.includes('owner')) throw conflict('Подразделения создаёт владелец');
    const b = parse(z.object({ name: z.string().min(2).max(200), city: z.string().min(2).max(80), kind: z.enum(['regional', 'partner_unit']).default('partner_unit') }), req.body);
    const r = await tx(async (t) => {
      const br = await one(t, `insert into branches(organization_id, name, city, kind) values ($1,$2,$3,$4) returning *`, [c.orgId, b.name, b.city, b.kind]);
      const pc = await one(t, `insert into profit_centers(organization_id, branch_id, code, name, kind) values ($1,$2,$3,$4,$5) returning *`,
        [c.orgId, br.id, `U-${br.id.slice(0, 6).toUpperCase()}`, b.name, b.kind === 'partner_unit' ? 'partner_unit' : 'branch']);
      await audit(t, c, 'unit.create', 'branch', br.id);
      return { branch: br, profitCenter: pc };
    });
    reply.status(201); return r;
  });

  app.get('/partner-units', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read', 'settings.manage');
    return q(db, `select pc.*, b.city, b.kind as branch_kind,
                         (select count(*)::int from specialists sp where sp.branch_id=b.id and sp.is_active) specialists,
                         (select count(*)::int from specialists sp where sp.branch_id=b.id and sp.is_active and sp.employment='partner_team') partner_specialists,
                         (select row_to_json(a) from (select id, partner_name, share_bp, reserve_bp, valid_from, valid_to from unit_agreements ua where ua.profit_center_id=pc.id and (ua.valid_to is null or ua.valid_to >= current_date) order by valid_from desc limit 1) a) as agreement
                    from profit_centers pc join branches b on b.id=pc.branch_id where pc.organization_id=$1 order by pc.name`, [c.orgId]);
  });

  // New terms = new row; the previous agreement is closed the day before (full history of conditions).
  app.post('/partner-units/:pcId/agreements', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'finance.confirm');
    if (!c.roles.includes('owner')) throw conflict('Условия партнёрства утверждает владелец');
    const { pcId } = req.params as { pcId: string };
    const pc = await one(db, `select * from profit_centers where id=$1 and organization_id=$2 and branch_id is not null`, [pcId, c.orgId]);
    if (!pc) throw hidden('unit');
    const b = parse(z.object({ partnerUserId: z.string().uuid().optional(), partnerName: z.string().min(2).max(200), shareBp: z.number().int().min(0).max(10000),
      reserveBp: z.number().int().min(0).max(10000).default(1000), includeSharedCosts: z.boolean().default(true), validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), terms: z.string().max(8000).optional() }), req.body);
    await assertOrgUser(db, c, b.partnerUserId, 'partner user');
    const r = await tx(async (t) => {
      await q(t, `update unit_agreements set valid_to = $2::date - 1 where profit_center_id=$1 and (valid_to is null or valid_to >= $2::date) and valid_from < $2::date`, [pcId, b.validFrom]);
      const r = await one(t, `insert into unit_agreements(profit_center_id, partner_user_id, partner_name, share_bp, reserve_bp, include_shared_costs, valid_from, terms, created_by)
                              values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`, [pcId, b.partnerUserId ?? null, b.partnerName, b.shareBp, b.reserveBp, b.includeSharedCosts, b.validFrom, b.terms ?? null, c.userId]);
      await audit(t, c, 'unit.agreement.create', 'unit_agreement', r.id, { details: b });
      return r;
    });
    reply.status(201); return r;
  });

  app.get('/partner-units/:pcId/agreements', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    const { pcId } = req.params as { pcId: string };
    if (!(await one(db, `select 1 from profit_centers where id=$1 and organization_id=$2`, [pcId, c.orgId]))) throw hidden('unit');
    return q(db, `select ua.*, u.full_name created_by_name from unit_agreements ua join users u on u.id=ua.created_by where profit_center_id=$1 order by valid_from desc`, [pcId]);
  });

  app.get('/partner-units/:pcId/result', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    const { pcId } = req.params as { pcId: string };
    const { period } = parse(z.object({ period: z.string().regex(/^\d{4}-\d{2}$/) }), req.query);
    if (!(await one(db, `select 1 from profit_centers where id=$1 and organization_id=$2`, [pcId, c.orgId]))) throw hidden('unit');
    const saved = await one(db, `select * from unit_period_results where profit_center_id=$1 and period=($2 || '-01')::date`, [pcId, period]);
    return saved ? { ...saved.snapshot, id: saved.id, status: saved.status, approvedAt: saved.approved_at } : { ...(await computeUnitResult(db, c.orgId, pcId, period)), status: 'preview' };
  });

  // Financial closing of a unit period: snapshot → approval by owner. Requires the org-level period to be closed.
  app.post('/partner-units/:pcId/close', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.confirm');
    const { pcId } = req.params as { pcId: string };
    const { period } = parse(z.object({ period: z.string().regex(/^\d{4}-\d{2}$/) }), req.body);
    if (!(await one(db, `select 1 from profit_centers where id=$1 and organization_id=$2`, [pcId, c.orgId]))) throw hidden('unit');
    const fp = await one(db, `select status from financial_periods where organization_id=$1 and period=($2 || '-01')::date`, [c.orgId, period]);
    if (fp?.status !== 'closed') throw conflict('Сначала закройте финансовый период организации');
    const res = await computeUnitResult(db, c.orgId, pcId, period);
    const r = await one(db, `insert into unit_period_results(profit_center_id, period, agreement_id, snapshot, partner_share_minor, created_by) values ($1,($2 || '-01')::date,$3,$4,$5,$6)
                             on conflict (profit_center_id, period) do update set snapshot=excluded.snapshot, partner_share_minor=excluded.partner_share_minor, agreement_id=excluded.agreement_id
                             where unit_period_results.status='draft' returning *`, [pcId, period, res.agreementId, JSON.stringify(res), res.partnerShareMinor, c.userId]);
    if (!r) throw conflict('Результат периода уже утверждён');
    await audit(db, c, 'unit.period.close', 'unit_period_result', r.id, { details: { period, partnerShare: res.partnerShareMinor } });
    return r;
  });

  app.post('/partner-units/results/:id/approve', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.confirm');
    if (!c.roles.includes('owner')) throw conflict('Утверждает владелец');
    const { id } = req.params as { id: string };
    const r = await q(db, `update unit_period_results u set status='approved', approved_by=$2, approved_at=now() from profit_centers pc
                            where u.id=$1 and pc.id=u.profit_center_id and pc.organization_id=$3 and u.status='draft' returning u.id`, [id, c.userId, c.orgId]);
    if (!r.length) throw hidden('result');
    await audit(db, c, 'unit.period.approve', 'unit_period_result', id);
    return { ok: true };
  });

  void badRequest;
}
