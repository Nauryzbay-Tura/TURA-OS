/**
 * TURA OS management analytics. Every metric is defined in docs/METRICS.md (id in comments: M-xx).
 * Two families:
 *   • PERIOD metrics — flows inside [from, to] (Asia/Almaty dates)
 *   • STATE metrics  — balances as of "now"
 * All money in tiyn (integer).
 */
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Db, getPool, one, q } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, Ctx } from '../core/rbac.js';

export interface Filters { from: string; to: string; branchId?: string; specialistId?: string; serviceCode?: string; sourceCode?: string }

export const FiltersSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  branchId: z.string().uuid().optional(), specialistId: z.string().uuid().optional(),
  serviceCode: z.string().max(60).optional(), sourceCode: z.string().max(60).optional(),
});

export function resolveFilters(ctx: Ctx, raw: z.infer<typeof FiltersSchema>): Filters {
  const today = new Date().toISOString().slice(0, 10);
  const f: Filters = { from: raw.from ?? today.slice(0, 8) + '01', to: raw.to ?? today, ...raw } as Filters;
  if (f.from > f.to) [f.from, f.to] = [f.to, f.from];
  // Branch-scoped users only ever see their branches.
  if (ctx.branchScope && (!f.branchId || !ctx.branchScope.includes(f.branchId))) f.branchId = ctx.branchScope[0];
  return f;
}

/** Tiny parameter collector so filter SQL stays parameterised. */
class P {
  vals: unknown[] = [];
  add(v: unknown) { this.vals.push(v); return `$${this.vals.length}`; }
}

/** WHERE fragment for a fact view. `cols` says which filter columns the view has. */
function where(p: P, org: string, f: Filters, alias: string, dateCol: string | null, cols: { specialist?: boolean; service?: boolean; source?: boolean } = {}) {
  const w = [`${alias}.organization_id = ${p.add(org)}`];
  if (dateCol) w.push(`${alias}.${dateCol} between ${p.add(f.from)}::date and ${p.add(f.to)}::date`);
  if (f.branchId) w.push(`${alias}.branch_id = ${p.add(f.branchId)}`);
  if (f.specialistId) w.push(cols.specialist ? `${alias}.specialist_id = ${p.add(f.specialistId)}` : 'false');
  if (f.serviceCode) w.push(cols.service ? `${alias}.service_id = (select id from services where organization_id=${p.add(org)} and code=${p.add(f.serviceCode)})` : 'false');
  if (f.sourceCode) w.push(cols.source ? `${alias}.source_id = (select id from lead_sources where organization_id=${p.add(org)} and code=${p.add(f.sourceCode)})` : 'false');
  return w.join(' and ');
}
const consultFilterOk = (f: Filters) => !f.specialistId && !f.serviceCode; // consultations have no specialist/course service

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const div = (a: number, b: number) => (b ? Math.round(a / b) : null);

// ───────────────────────── PERIOD ─────────────────────────
export async function periodMetrics(db: Db, org: string, f: Filters) {
  let p = new P();
  const sess = await one(db, `select coalesce(sum(earned_minor),0)::bigint earned, coalesce(sum(cost_minor),0)::bigint cost,
                                     count(*) filter (where status='completed')::int sessions
                                from v_session_facts s where ${where(p, org, f, 's', 'service_date', { specialist: true, service: true, source: true })}`, p.vals);
  p = new P();
  const courseCost = await one(db, `select coalesce(sum(cost_minor),0)::bigint v from v_course_cost_facts c where ${where(p, org, f, 'c', 'service_date', { specialist: true, service: true, source: true })}`, p.vals);
  p = new P();
  const cons = consultFilterOk(f) ? await one(db, `select coalesce(sum(earned_minor),0)::bigint v, count(*)::int n from v_consult_facts c where ${where(p, org, f, 'c', 'service_date', { source: true })}`, p.vals) : { v: 0, n: 0 };
  p = new P();
  const cash = f.specialistId ? { v: null, refunds: null } : await one(db, `select coalesce(sum(amount_minor),0)::bigint v, coalesce(-sum(amount_minor) filter (where kind='refund'),0)::bigint refunds
                                  from v_cash_facts c where ${where(p, org, f, 'c', 'cash_date', { service: true, source: true })}`, p.vals);
  p = new P();
  const inv = await one(db, `select coalesce(sum(i.amount_minor),0)::bigint v from invoices i join patients pt on pt.id=i.patient_id
                              where i.organization_id=${p.add(org)} and i.status <> 'cancelled' and (i.issued_at at time zone 'Asia/Almaty')::date between ${p.add(f.from)}::date and ${p.add(f.to)}::date
                              ${f.branchId ? `and pt.branch_id=${p.add(f.branchId)}` : ''}`, p.vals);
  // Opex: not attributable to specialist/service/source filters → reported only without those filters.
  p = new P();
  const opexAllowed = !f.specialistId && !f.serviceCode;
  const opex = opexAllowed ? await one(db, `select coalesce(sum(e.amount_minor),0)::bigint v,
                                    coalesce(sum(e.amount_minor) filter (where e.category in ('advertising','marketing')),0)::bigint mkt
                               from expenses e left join profit_centers pc on pc.id=e.profit_center_id
                              where e.organization_id=${p.add(org)} and e.incurred_on between ${p.add(f.from)}::date and ${p.add(f.to)}::date
                              ${f.branchId ? `and (pc.branch_id=${p.add(f.branchId)} or e.branch_id=${p.add(f.branchId)})` : ''}
                              ${f.sourceCode ? `and e.lead_source_id=(select id from lead_sources where organization_id=${p.add(org)} and code=${p.add(f.sourceCode)})` : ''}`, p.vals) : { v: null, mkt: null };
  const earned = sess.earned + cons.v;
  const direct = sess.cost + courseCost.v;
  const gm = earned - direct;
  return {
    earnedRevenueMinor: earned,            // M-01
    sessionRevenueMinor: sess.earned, consultationRevenueMinor: cons.v, sessionsDelivered: sess.sessions, consultationsDone: cons.n,
    cashInMinor: cash.v,                   // M-02 (null when filtered by specialist — cash is not attributable)
    refundsMinor: cash.refunds,
    invoicedMinor: inv.v,                  // M-03
    directCostMinor: direct,               // M-04
    grossMarginMinor: gm, grossMarginPct: pct(gm, earned), // M-05
    operatingExpensesMinor: opex.v,        // M-06
    marketingSpendMinor: opex.mkt,
    operatingProfitMinor: opex.v === null ? null : gm - opex.v, // M-07
  };
}

// M-10 conversions: cohort (leads created in period, outcome ever) vs flow (events in period).
export async function conversions(db: Db, org: string, f: Filters) {
  let p = new P();
  const lw = [`l.organization_id=${p.add(org)}`, `l.merged_into_id is null`, `(l.created_at at time zone 'Asia/Almaty')::date between ${p.add(f.from)}::date and ${p.add(f.to)}::date`];
  if (f.branchId) lw.push(`l.branch_id=${p.add(f.branchId)}`);
  if (f.sourceCode) lw.push(`l.source_id=(select id from lead_sources where organization_id=${p.add(org)} and code=${p.add(f.sourceCode)})`);
  const cohort = await one(db, `select count(*)::int leads,
      count(*) filter (where exists (select 1 from consultations c where c.lead_id=l.id and c.status='done'))::int consulted,
      count(*) filter (where exists (select 1 from courses co join invoices i on i.course_id=co.id join payments pa on pa.invoice_id=i.id
                                     where (co.lead_id=l.id or co.patient_id=l.patient_id) and pa.status='confirmed'))::int paid
      from leads l where ${lw.join(' and ')}`, p.vals);
  p = new P();
  const flowCons = consultFilterOk(f) ? await one(db, `select count(*)::int n from v_consult_facts c where ${where(p, org, f, 'c', 'service_date', { source: true })}`, p.vals) : { n: null };
  p = new P();
  const fw = [`fp.organization_id=${p.add(org)}`, `fp.first_paid_on between ${p.add(f.from)}::date and ${p.add(f.to)}::date`];
  if (f.branchId) fw.push(`pt.branch_id=${p.add(f.branchId)}`);
  if (f.sourceCode) fw.push(`vs.source_id=(select id from lead_sources where organization_id=${p.add(org)} and code=${p.add(f.sourceCode)})`);
  const flowPaid = await one(db, `select count(*)::int n from v_patient_first_payment fp join patients pt on pt.id=fp.patient_id join v_patient_source vs on vs.patient_id=fp.patient_id where ${fw.join(' and ')}`, p.vals);
  return {
    cohort: { leads: cohort.leads, consulted: cohort.consulted, paid: cohort.paid, toConsultationPct: pct(cohort.consulted, cohort.leads), toPaidCoursePct: pct(cohort.paid, cohort.leads),
      note: 'Заявки, созданные в периоде; исход — на сегодня. Свежие когорты ещё «дозревают».' },
    flow: { consultationsDone: flowCons.n, newPayingPatients: flowPaid.n, consultationToPaidRatioPct: flowCons.n ? pct(flowPaid.n, flowCons.n) : null,
      note: 'События, произошедшие в периоде, независимо от даты заявки.' },
  };
}

// M-11/M-12 CAC: blended and per source. Denominator = patients whose FIRST confirmed course payment is in the period.
export async function cac(db: Db, org: string, f: Filters) {
  const p = new P();
  const o = p.add(org), a = p.add(f.from), b = p.add(f.to);
  const br = f.branchId ? p.add(f.branchId) : null;
  const rows = await q(db, `
    with spend as (
      select e.lead_source_id as source_id, sum(e.amount_minor)::bigint v from expenses e left join profit_centers pc on pc.id=e.profit_center_id
       where e.organization_id=${o} and e.category in ('advertising','marketing') and e.incurred_on between ${a}::date and ${b}::date
       ${br ? `and (pc.branch_id=${br} or e.branch_id=${br})` : ''} group by 1),
    newp as (
      select vs.source_id, count(*)::int n from v_patient_first_payment fp join patients pt on pt.id=fp.patient_id join v_patient_source vs on vs.patient_id=fp.patient_id
       where fp.organization_id=${o} and fp.first_paid_on between ${a}::date and ${b}::date ${br ? `and pt.branch_id=${br}` : ''} group by 1)
    select coalesce(s.name, 'Не указан') as source, coalesce(s.code, '') as code, coalesce(spend.v,0)::bigint spend_minor, coalesce(newp.n,0)::int new_paying
      from (select source_id from spend union select source_id from newp) k
      left join spend on spend.source_id is not distinct from k.source_id left join newp on newp.source_id is not distinct from k.source_id
      left join lead_sources s on s.id=k.source_id order by spend_minor desc, new_paying desc`, p.vals);
  const spend = rows.reduce((s, r) => s + r.spend_minor, 0), np = rows.reduce((s, r) => s + r.new_paying, 0);
  return {
    blended: { spendMinor: spend, newPayingPatients: np, cacMinor: div(spend, np) },
    bySource: rows.map((r) => ({ ...r, cac_minor: div(r.spend_minor, r.new_paying), note: r.new_paying === 0 && r.spend_minor > 0 ? 'расходы без оплативших пациентов' : r.spend_minor === 0 && r.new_paying > 0 ? 'нет отнесённых расходов (органика/партнёры или не размечено)' : null })),
    unattributedSpendMinor: rows.filter((r) => !r.code).reduce((s, r) => s + r.spend_minor, 0),
  };
}

// M-13..15 LTV for the cohort of patients who became paying in [from, to] (lifetime to date).
export async function ltv(db: Db, org: string, f: Filters) {
  const p = new P();
  const o = p.add(org), a = p.add(f.from), b = p.add(f.to);
  const br = f.branchId ? p.add(f.branchId) : null;
  const src = f.sourceCode ? p.add(f.sourceCode) : null;
  const r = await one(db, `
    with cohort as (
      select fp.patient_id from v_patient_first_payment fp join patients pt on pt.id=fp.patient_id join v_patient_source vs on vs.patient_id=fp.patient_id
       where fp.organization_id=${o} and fp.first_paid_on between ${a}::date and ${b}::date ${br ? `and pt.branch_id=${br}` : ''}
       ${src ? `and vs.source_id=(select id from lead_sources where organization_id=${o} and code=${src})` : ''}),
    per as (
      select c.patient_id,
        coalesce((select sum(earned_minor) from v_session_facts s where s.patient_id=c.patient_id),0)
          + coalesce((select sum(earned_minor) from v_consult_facts k where k.patient_id=c.patient_id),0) as revenue,
        coalesce((select sum(cost_minor) from v_session_facts s where s.patient_id=c.patient_id),0)
          + coalesce((select sum(x.cost_minor) from v_course_cost_facts x join courses co on co.id=x.course_id where co.patient_id=c.patient_id),0) as cost,
        coalesce((select sum(amount_minor) from v_cash_facts k where k.patient_id=c.patient_id),0) as cash,
        (select count(*) from courses co where co.patient_id=c.patient_id and co.status <> 'cancelled') as courses
      from cohort c)
    select count(*)::int n, coalesce(avg(revenue),0)::bigint revenue, coalesce(avg(revenue - cost),0)::bigint contribution, coalesce(avg(cash),0)::bigint cash,
           coalesce(avg(courses),0)::numeric(6,2) avg_courses, count(*) filter (where courses >= 2)::int repeaters from per`, p.vals);
  return {
    cohortPatients: r.n, revenueLtvMinor: r.revenue, contributionLtvMinor: r.contribution, cashLtvMinor: r.cash,
    avgCoursesPerPatient: Number(r.avg_courses), repeatRatePct: pct(r.repeaters, r.n),
    sufficient: r.n >= 5, note: r.n < 5 ? 'Недостаточно наблюдений (меньше 5 пациентов) — показатель неустойчив' : 'LTV на сегодня; для свежих когорт будет расти',
  };
}

// M-16 primary vs repeat course economics (sessions delivered in period)
export async function primaryVsRepeat(db: Db, org: string, f: Filters) {
  const p = new P();
  const rows = await q(db, `select s.is_repeat, count(distinct s.course_id)::int courses, coalesce(sum(s.earned_minor),0)::bigint earned, coalesce(sum(s.cost_minor),0)::bigint cost
                              from v_session_facts s where ${where(p, org, f, 's', 'service_date', { specialist: true, service: true, source: true })} and s.status='completed'
                             group by s.is_repeat`, p.vals);
  const pick = (rep: boolean) => { const r = rows.find((x) => x.is_repeat === rep) ?? { courses: 0, earned: 0, cost: 0 }; return { courses: r.courses, earnedMinor: r.earned, directCostMinor: r.cost, marginMinor: r.earned - r.cost, marginPct: pct(r.earned - r.cost, r.earned) }; };
  return { primary: pick(false), repeat: pick(true) };
}

// M-17 time series
export async function timeseries(db: Db, org: string, f: Filters, grain: 'month' | 'week') {
  const g = grain === 'week' ? 'week' : 'month';
  let p = new P();
  const earned = await q(db, `select date_trunc('${g}', service_date)::date b, sum(earned_minor)::bigint v from (
      select service_date, earned_minor from v_session_facts s where ${where(p, org, f, 's', 'service_date', { specialist: true, service: true, source: true })}
      ${consultFilterOk(f) ? `union all select service_date, earned_minor from v_consult_facts c where ${where(p, org, f, 'c', 'service_date', { source: true })}` : ''}) x group by 1`, p.vals);
  p = new P();
  const cost = await q(db, `select date_trunc('${g}', service_date)::date b, sum(cost_minor)::bigint v from (
      select service_date, cost_minor from v_session_facts s where ${where(p, org, f, 's', 'service_date', { specialist: true, service: true, source: true })}
      union all select service_date, cost_minor from v_course_cost_facts c where ${where(p, org, f, 'c', 'service_date', { specialist: true, service: true, source: true })}) x group by 1`, p.vals);
  p = new P();
  const cash = f.specialistId ? [] : await q(db, `select date_trunc('${g}', cash_date)::date b, sum(amount_minor)::bigint v from v_cash_facts c where ${where(p, org, f, 'c', 'cash_date', { service: true, source: true })} group by 1`, p.vals);
  p = new P();
  const opex = f.specialistId || f.serviceCode ? [] : await q(db, `select date_trunc('${g}', incurred_on)::date b, sum(amount_minor)::bigint v from expenses e left join profit_centers pc on pc.id=e.profit_center_id
       where e.organization_id=${p.add(org)} and incurred_on between ${p.add(f.from)}::date and ${p.add(f.to)}::date ${f.branchId ? `and (pc.branch_id=${p.add(f.branchId)} or e.branch_id=${p.add(f.branchId)})` : ''} group by 1`, p.vals);
  const buckets: string[] = [];
  const d = new Date(f.from + 'T00:00:00Z');
  if (g === 'month') d.setUTCDate(1); else d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  while (d.toISOString().slice(0, 10) <= f.to) { buckets.push(d.toISOString().slice(0, 10)); if (g === 'month') d.setUTCMonth(d.getUTCMonth() + 1); else d.setUTCDate(d.getUTCDate() + 7); }
  const m = (rows: any[]) => new Map(rows.map((r) => [String(r.b).slice(0, 10), r.v]));
  const E = m(earned), C = m(cost), K = m(cash), O = m(opex);
  return buckets.map((b) => {
    const e = E.get(b) ?? 0, c = C.get(b) ?? 0, o = O.get(b) ?? 0;
    return { bucket: b, earnedMinor: e, cashInMinor: K.get(b) ?? 0, directCostMinor: c, opexMinor: o, operatingProfitMinor: e - c - o };
  });
}

// M-18 cohorts by month of first payment
export async function cohorts(db: Db, org: string, f: Filters) {
  const p = new P();
  const rows = await q(db, `
    with c as (select fp.patient_id, date_trunc('month', fp.first_paid_on)::date cohort from v_patient_first_payment fp join patients pt on pt.id=fp.patient_id
                where fp.organization_id=${p.add(org)} and fp.first_paid_on between ${p.add(f.from)}::date and ${p.add(f.to)}::date ${f.branchId ? `and pt.branch_id=${p.add(f.branchId)}` : ''}),
    rev as (select c.cohort, c.patient_id, (date_part('year', age(date_trunc('month', s.service_date), c.cohort)) * 12 + date_part('month', age(date_trunc('month', s.service_date), c.cohort)))::int m, s.earned_minor
              from c join v_session_facts s on s.patient_id=c.patient_id where s.status='completed')
    select c.cohort, count(distinct c.patient_id)::int patients,
           count(distinct c.patient_id) filter (where (select count(*) from courses co where co.patient_id=c.patient_id and co.status <> 'cancelled') >= 2)::int repeaters,
           coalesce((select json_object_agg(m, v order by m) from (select m, sum(earned_minor)::bigint v from rev r where r.cohort=c.cohort group by m) z), '{}'::json) as revenue_by_month
      from c group by c.cohort order by c.cohort`, p.vals);
  return rows.map((r) => ({ cohort: String(r.cohort).slice(0, 7), patients: r.patients, repeatRatePct: pct(r.repeaters, r.patients), revenueByMonthMinor: r.revenue_by_month }));
}

// ───────────────────────── STATE ─────────────────────────
// M-20..24
export async function stateMetrics(db: Db, org: string, f: Pick<Filters, 'branchId'>) {
  const p = new P();
  const o = p.add(org);
  const br = f.branchId ? p.add(f.branchId) : null;
  const b = await one(db, `select
      coalesce(sum(greatest(delivered_minor - paid_minor, 0)),0)::bigint receivable_delivered,
      coalesce(sum(greatest(paid_minor - delivered_minor, 0)),0)::bigint prepayments,
      coalesce(sum(greatest(due_minor - greatest(delivered_minor, paid_minor), 0)) filter (where status not in ('cancelled','completed')),0)::bigint contracted_not_due,
      coalesce(sum(greatest(due_minor - paid_minor, 0)),0)::bigint invoice_balance
    from v_course_balance v where v.organization_id=${o} ${br ? `and v.branch_id=${br}` : ''}`, p.vals);
  const p2 = new P();
  const o2 = p2.add(org); const br2 = f.branchId ? p2.add(f.branchId) : null;
  const consultsUnpaid = await one(db, `select coalesce(sum(greatest(coalesce(i.adjusted_amount_minor, i.amount_minor)
      - (coalesce((select sum(p.amount_minor) from payments p where p.invoice_id=i.id and p.status='confirmed'),0)), 0)),0)::bigint v
      from invoices i join patients pt on pt.id=i.patient_id where i.organization_id=${o2} and i.consultation_id is not null and i.status <> 'cancelled' ${br2 ? `and pt.branch_id=${br2}` : ''}`, p2.vals);
  const p3 = new P();
  const o3 = p3.add(org); const br3 = f.branchId ? p3.add(f.branchId) : null;
  const sp = await one(db, `select
      coalesce((select sum(a.amount_minor) from accruals a join specialists s on s.id=a.specialist_id join users u on u.id=s.user_id
                 where u.organization_id=${o3} and a.status in ('accrued','approved') ${br3 ? `and s.branch_id=${br3}` : ''}),0)::bigint payable,
      coalesce((select sum(coalesce(a.payout_per_session_minor,0)) from therapy_sessions ts join assignments a on a.id=ts.assignment_id join courses co on co.id=ts.course_id join patients pt on pt.id=co.patient_id
                 where co.organization_id=${o3} and ts.status='scheduled' ${br3 ? `and pt.branch_id=${br3}` : ''}),0)::bigint future_obligations,
      (select count(distinct co.patient_id)::int from courses co join patients pt on pt.id=co.patient_id where co.organization_id=${o3} and co.status in ('active','reassessment') ${br3 ? `and pt.branch_id=${br3}` : ''}) active_patients,
      (select count(*)::int from courses co join patients pt on pt.id=co.patient_id where co.organization_id=${o3} and co.status in ('active','reassessment') ${br3 ? `and pt.branch_id=${br3}` : ''}) active_courses`, p3.vals);
  return {
    asOf: new Date().toISOString(),
    receivableForDeliveredMinor: b.receivable_delivered + consultsUnpaid.v, // M-20 услуги оказаны, не оплачены
    prepaymentsMinor: b.prepayments,                                       // M-21 оплачено вперёд (обязательство оказать услугу)
    contractedNotDueMinor: b.contracted_not_due,                           // M-22 выставлено, не оказано и не оплачено
    invoiceBalanceMinor: b.invoice_balance + consultsUnpaid.v,             // M-23 остаток по счетам всего
    specialistPayableMinor: sp.payable,                                    // M-24 начислено специалистам, не выплачено
    futureSpecialistObligationsMinor: sp.future_obligations,               // M-25 запланированные занятия × ставка
    activePatients: sp.active_patients, activeCourses: sp.active_courses,
  };
}

// M-30 cash-flow forecast (explicit assumptions, weekly)
export async function cashflowForecast(db: Db, org: string, weeks: number) {
  const start = new Date(); start.setUTCHours(0, 0, 0, 0); start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const wk = (d: Date) => Math.max(0, Math.floor((d.getTime() - start.getTime()) / (7 * 864e5)));
  const out = Array.from({ length: weeks }, (_, i) => ({ week: new Date(start.getTime() + i * 7 * 864e5).toISOString().slice(0, 10), inflowMinor: 0, outflowMinor: 0, netMinor: 0, cumulativeMinor: 0 }));
  const add = (i: number, k: 'inflowMinor' | 'outflowMinor', v: number) => { if (i < weeks) out[i][k] += v; };
  // Inflows: outstanding balance of open courses → week of next scheduled session (assumption A1); otherwise week 0.
  for (const r of await q(db, `select v.due_minor - v.paid_minor as bal,
        (select min(ts.scheduled_start) from therapy_sessions ts where ts.course_id=v.course_id and ts.status='scheduled') as next_s
      from v_course_balance v where v.organization_id=$1 and v.status in ('planned','active','reassessment') and v.due_minor > v.paid_minor`, [org]))
    add(r.next_s ? wk(new Date(r.next_s)) : 0, 'inflowMinor', r.bal);
  // Pending (registered, unconfirmed) payments → week 0 (A2)
  const pend = await one(db, `select coalesce(sum(p.amount_minor),0)::bigint v from payments p join invoices i on i.id=p.invoice_id where i.organization_id=$1 and p.status='pending'`, [org]);
  add(0, 'inflowMinor', pend.v);
  // Outflows: unpaid accruals → week 0 (A3); scheduled sessions × payout → their week (A4); opex run-rate = avg of last 90 days (A5)
  const payable = await one(db, `select coalesce(sum(a.amount_minor),0)::bigint v from accruals a join specialists s on s.id=a.specialist_id join users u on u.id=s.user_id where u.organization_id=$1 and a.status in ('accrued','approved')`, [org]);
  add(0, 'outflowMinor', payable.v);
  for (const r of await q(db, `select ts.scheduled_start, coalesce(a.payout_per_session_minor,0)::bigint v from therapy_sessions ts join assignments a on a.id=ts.assignment_id join courses co on co.id=ts.course_id
                                where co.organization_id=$1 and ts.status='scheduled'`, [org])) add(wk(new Date(r.scheduled_start)), 'outflowMinor', r.v);
  const run = await one(db, `select coalesce(sum(amount_minor),0)::bigint v from expenses where organization_id=$1 and incurred_on > current_date - 90`, [org]);
  const weeklyOpex = Math.round(run.v / (90 / 7));
  for (let i = 0; i < weeks; i++) add(i, 'outflowMinor', weeklyOpex);
  let cum = 0;
  for (const w of out) { w.netMinor = w.inflowMinor - w.outflowMinor; cum += w.netMinor; w.cumulativeMinor = cum; }
  return {
    weeks: out,
    assumptions: [
      'A1: остаток по открытому курсу поступит в неделю ближайшего запланированного занятия (или в текущую неделю)',
      'A2: зарегистрированные, но не подтверждённые платежи поступят в текущую неделю',
      'A3: начисленные, но не выплаченные суммы специалистам выплачиваются в текущую неделю',
      'A4: запланированные занятия будут проведены, выплата по ставке назначения в неделю занятия',
      `A5: операционные расходы — средние за последние 90 дней (${(weeklyOpex / 100).toFixed(0)} ₸ в неделю)`,
      'Новые продажи в прогноз не включены (консервативный сценарий)',
    ],
  };
}

// M-31 plan-fact by month and metric
export async function planFact(db: Db, org: string, from: string, to: string, profitCenterId?: string) {
  const budgets = await q(db, `select b.*, pc.branch_id from budgets b left join profit_centers pc on pc.id=b.profit_center_id
                                where b.organization_id=$1 and b.period between date_trunc('month',$2::date) and $3::date and b.profit_center_id is not distinct from $4::uuid
                                order by period, metric`, [org, from, to, profitCenterId ?? null]);
  const rows = [];
  for (const b of budgets) {
    const ps = String(b.period).slice(0, 10);
    const pe = new Date(ps + 'T00:00:00Z'); pe.setUTCMonth(pe.getUTCMonth() + 1); pe.setUTCDate(0);
    const f: Filters = { from: ps, to: pe.toISOString().slice(0, 10), branchId: b.branch_id ?? undefined };
    let actual: number | null;
    if (b.metric === 'new_paying_patients') actual = (await cac(db, org, f)).blended.newPayingPatients;
    else if (b.metric === 'marketing') actual = (await periodMetrics(db, org, f)).marketingSpendMinor;
    else {
      const m = await periodMetrics(db, org, f);
      actual = ({ earned_revenue: m.earnedRevenueMinor, cash_in: m.cashInMinor, direct_cost: m.directCostMinor, opex: m.operatingExpensesMinor, sessions: m.sessionsDelivered } as any)[b.metric];
    }
    rows.push({ period: ps.slice(0, 7), metric: b.metric, planned: b.planned, actual, deviation: actual === null ? null : actual - b.planned, executionPct: actual === null ? null : pct(actual, b.planned) });
  }
  return rows;
}

// M-32 P&L by profit centre with allocation of corporate (shared) costs by earned-revenue share
export async function profitCenterPnL(db: Db, org: string, from: string, to: string) {
  const centers = await q(db, `select * from profit_centers where organization_id=$1 order by kind, name`, [org]);
  const res = [];
  for (const pc of centers.filter((c) => c.branch_id)) {
    const m = await periodMetrics(db, org, { from, to, branchId: pc.branch_id });
    const ownOpex = await one(db, `select coalesce(sum(amount_minor),0)::bigint v from expenses where organization_id=$1 and incurred_on between $2 and $3 and (profit_center_id=$4 or (profit_center_id is null and branch_id=$5))`, [org, from, to, pc.id, pc.branch_id]);
    res.push({ profitCenter: pc, earnedRevenueMinor: m.earnedRevenueMinor, directCostMinor: m.directCostMinor, grossMarginMinor: m.grossMarginMinor, directOpexMinor: ownOpex.v });
  }
  const shared = await one(db, `select coalesce(sum(amount_minor),0)::bigint v from expenses e where organization_id=$1 and incurred_on between $2 and $3
                                 and (profit_center_id in (select id from profit_centers where organization_id=$1 and branch_id is null) or (profit_center_id is null and branch_id is null))`, [org, from, to]);
  const totalRev = res.reduce((s, r) => s + r.earnedRevenueMinor, 0);
  let allocated = 0;
  res.forEach((r, i) => {
    const share = i === res.length - 1 ? shared.v - allocated : (totalRev ? Math.floor((shared.v * r.earnedRevenueMinor) / totalRev) : Math.floor(shared.v / res.length));
    allocated += share;
    Object.assign(r, { allocatedSharedCostMinor: share, contributionMinor: r.grossMarginMinor - r.directOpexMinor, profitAfterAllocationMinor: r.grossMarginMinor - r.directOpexMinor - share });
  });
  return { centers: res, sharedCostsMinor: shared.v, allocationBasis: 'доля выручки по оказанным услугам за период' };
}

export async function analyticsRoutes(app: FastifyInstance) {
  const db = getPool();
  const F = (req: any) => { const c = auth(req); requirePerm(c, 'finance.read'); return { c, f: resolveFilters(c, parse(FiltersSchema, req.query)) }; };
  app.get('/analytics/period', async (req) => { const { c, f } = F(req); return { filters: f, ...(await periodMetrics(db, c.orgId, f)) }; });
  app.get('/analytics/state', async (req) => { const { c, f } = F(req); return stateMetrics(db, c.orgId, f); });
  app.get('/analytics/conversions', async (req) => { const c = auth(req); requirePerm(c, 'dashboard.read', 'analytics.marketing'); return conversions(db, c.orgId, resolveFilters(c, parse(FiltersSchema, req.query))); });
  app.get('/analytics/cac', async (req) => { const c = auth(req); requirePerm(c, 'finance.read', 'analytics.marketing'); return cac(db, c.orgId, resolveFilters(c, parse(FiltersSchema, req.query))); });
  app.get('/analytics/ltv', async (req) => { const { c, f } = F(req); return ltv(db, c.orgId, f); });
  app.get('/analytics/course-mix', async (req) => { const { c, f } = F(req); return primaryVsRepeat(db, c.orgId, f); });
  app.get('/analytics/timeseries', async (req) => {
    const { c, f } = F(req);
    const g = parse(z.object({ grain: z.enum(['month', 'week']).default('month') }), { grain: (req.query as any).grain });
    return timeseries(db, c.orgId, f, g.grain);
  });
  app.get('/analytics/cohorts', async (req) => { const { c, f } = F(req); return cohorts(db, c.orgId, f); });
  app.get('/analytics/cashflow-forecast', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    const { weeks } = parse(z.object({ weeks: z.coerce.number().int().min(1).max(26).default(8) }), req.query);
    return cashflowForecast(db, c.orgId, weeks);
  });
  app.get('/analytics/plan-fact', async (req) => {
    const { c, f } = F(req);
    const pc = parse(z.object({ profitCenterId: z.string().uuid().optional() }), { profitCenterId: (req.query as any).profitCenterId });
    return planFact(db, c.orgId, f.from, f.to, pc.profitCenterId);
  });
  app.get('/analytics/profit-centers', async (req) => { const { c, f } = F(req); return profitCenterPnL(db, c.orgId, f.from, f.to); });
}

// ── Drill-down to permitted primary records (owner/finance) ──
export async function drill(db: Db, org: string, f: Filters, metric: string) {
  const p = new P();
  switch (metric) {
    case 'earned':
      return q(db, `select s.service_date as date, pt.full_name as patient, u.full_name as specialist, sv.name as product, s.earned_minor as amount_minor, s.cost_minor
                      from v_session_facts s join patients pt on pt.id=s.patient_id join specialists sp on sp.id=s.specialist_id join users u on u.id=sp.user_id join services sv on sv.id=s.service_id
                     where ${where(p, org, f, 's', 'service_date', { specialist: true, service: true, source: true })} and s.status='completed' order by s.service_date desc limit 500`, p.vals);
    case 'cash':
      return q(db, `select c.cash_date as date, pt.full_name as patient, c.kind, c.amount_minor from v_cash_facts c join patients pt on pt.id=c.patient_id
                     where ${where(p, org, f, 'c', 'cash_date', { service: true, source: true })} order by c.cash_date desc limit 500`, p.vals);
    case 'receivable':
      return q(db, `select pt.full_name as patient, sv.name as product, v.status, v.due_minor, v.delivered_minor, v.paid_minor, greatest(v.delivered_minor - v.paid_minor, 0) as amount_minor
                      from v_course_balance v join patients pt on pt.id=v.patient_id join services sv on sv.id=v.service_id
                     where v.organization_id=${p.add(org)} and v.delivered_minor > v.paid_minor ${f.branchId ? `and v.branch_id=${p.add(f.branchId)}` : ''} order by amount_minor desc limit 500`, p.vals);
    case 'prepayments':
      return q(db, `select pt.full_name as patient, sv.name as product, v.status, v.paid_minor, v.delivered_minor, greatest(v.paid_minor - v.delivered_minor, 0) as amount_minor
                      from v_course_balance v join patients pt on pt.id=v.patient_id join services sv on sv.id=v.service_id
                     where v.organization_id=${p.add(org)} and v.paid_minor > v.delivered_minor ${f.branchId ? `and v.branch_id=${p.add(f.branchId)}` : ''} order by amount_minor desc limit 500`, p.vals);
    case 'opex':
      return q(db, `select e.incurred_on as date, e.category, e.description, e.amount_minor from expenses e where e.organization_id=${p.add(org)}
                     and e.incurred_on between ${p.add(f.from)}::date and ${p.add(f.to)}::date order by e.incurred_on desc limit 500`, p.vals);
    case 'new_paying':
      return q(db, `select fp.first_paid_on as date, pt.full_name as patient, coalesce(ls.name,'—') as source from v_patient_first_payment fp join patients pt on pt.id=fp.patient_id
                      join v_patient_source vs on vs.patient_id=fp.patient_id left join lead_sources ls on ls.id=vs.source_id
                     where fp.organization_id=${p.add(org)} and fp.first_paid_on between ${p.add(f.from)}::date and ${p.add(f.to)}::date order by fp.first_paid_on desc limit 500`, p.vals);
    default: return [];
  }
}

export async function ownerDesk(db: Db, org: string) {
  const one1 = async (sql: string) => (await one(db, sql, [org])).n as number;
  const problems = [
    { key: 'incidents_open', label: 'Открытые клинические инциденты', n: await one1(`select count(*)::int n from incidents i join patients p on p.id=i.patient_id where p.organization_id=$1 and i.status='open'`), weight: 5, link: '/quality' },
    { key: 'reports_overdue', label: 'Занятия без отчёта более 24 ч', n: await one1(`select count(*)::int n from therapy_sessions ts join courses co on co.id=ts.course_id where co.organization_id=$1 and ts.status='scheduled' and ts.scheduled_end < now() - interval '24 hours'`), weight: 4, link: '/quality' },
    { key: 'payments_pending', label: 'Несверенные платежи', n: await one1(`select count(*)::int n from payments p join invoices i on i.id=p.invoice_id where i.organization_id=$1 and p.status='pending'`), weight: 3, link: '/finance' },
    { key: 'receivable_delivered', label: 'Курсы с долгом за оказанные занятия', n: await one1(`select count(*)::int n from v_course_balance where organization_id=$1 and delivered_minor > paid_minor`), weight: 3, link: '/finance' },
    { key: 'assignments_waiting', label: 'Назначения без специалиста', n: await one1(`select count(*)::int n from assignments a join courses co on co.id=a.course_id where co.organization_id=$1 and a.status in ('created','clinically_reviewed','offered','replacement_needed')`), weight: 3, link: '/marketplace' },
    { key: 'tasks_overdue', label: 'Просроченные задачи', n: await one1(`select count(*)::int n from tasks where organization_id=$1 and done_at is null and due_at < now()`), weight: 2, link: '/retention' },
    { key: 'supervision_open', label: 'Открытые запросы супервизии', n: await one1(`select count(*)::int n from supervision_requests where organization_id=$1 and status='open'`), weight: 2, link: '/quality' },
    { key: 'complaints', label: 'Низкие оценки семей (≤2)', n: await one1(`select count(*)::int n from patient_feedback f join patients p on p.id=f.patient_id where p.organization_id=$1 and f.rating <= 2 and f.created_at > now() - interval '30 days'`), weight: 3, link: '/quality' },
  ].map((x) => ({ ...x, score: x.n * x.weight })).filter((x) => x.n > 0).sort((a, b) => b.score - a.score);
  const decisions = [
    ...(await q(db, `select 'legal_approval' kind, 'Юридическое подтверждение коммерческого договора: ' || p.name as label, a.id from partner_agreements a join partners p on p.id=a.partner_id
                     where p.organization_id=$1 and a.commercial and a.legal_approved_at is null and a.status='draft'`, [org])),
    ...(await q(db, `select 'unit_result' kind, 'Утвердить результат подразделения ' || pc.name || ' за ' || to_char(u.period,'YYYY-MM') as label, u.id from unit_period_results u join profit_centers pc on pc.id=u.profit_center_id
                     where pc.organization_id=$1 and u.status='draft'`, [org])),
    ...(await q(db, `select 'period_close' kind, 'Закрыть финансовый период ' || to_char(m,'YYYY-MM') as label, to_char(m,'YYYY-MM') as id
                       from generate_series(date_trunc('month', now() - interval '3 months'), date_trunc('month', now() - interval '1 month'), interval '1 month') m
                      where not exists (select 1 from financial_periods fp where fp.organization_id=$1 and fp.period=m::date and fp.status='closed')`, [org])),
  ];
  return { problems, decisions };
}

export async function analyticsExtraRoutes(app: FastifyInstance) {
  const db = getPool();
  app.get('/analytics/drill', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    const f = resolveFilters(c, parse(FiltersSchema, req.query));
    const { metric } = parse(z.object({ metric: z.enum(['earned', 'cash', 'receivable', 'prepayments', 'opex', 'new_paying']) }), { metric: (req.query as any).metric });
    return drill(db, c.orgId, f, metric);
  });
  app.get('/admin/owner-desk', async (req) => {
    const c = auth(req); requirePerm(c, 'dashboard.read');
    return ownerDesk(db, c.orgId);
  });
}
