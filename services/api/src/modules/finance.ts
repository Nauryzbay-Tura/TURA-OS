import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, q, one, tx, Db } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, assertPatientAccess } from '../core/rbac.js';
import { audit } from '../core/audit.js';
import { hidden, conflict, badRequest } from '../core/errors.js';
import { moveLead } from './crm.js';
import { idempotent } from '../core/guards.js';

/** Net confirmed money on an invoice: confirmed payments minus refunds. */
export const NET_PAID = (inv: string) => `(coalesce((select sum(p.amount_minor) from payments p where p.invoice_id=${inv}.id and p.status='confirmed'),0)
  - coalesce((select sum(r.amount_minor) from refunds r join payments p on p.id=r.payment_id where p.invoice_id=${inv}.id),0))::bigint`;
/** A-12: exact per-session share of a course price — the remainder tiyns go to the first sessions, so the shares sum to the price. */
export const SESSION_EARNED = (ts: string, co: string) =>
  `(((${co}.price_minor - ${co}.discount_minor) / ${co}.sessions_planned) + case when ${ts}.seq <= ((${co}.price_minor - ${co}.discount_minor) % ${co}.sessions_planned) then 1 else 0 end)`;

const Period = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const period = (p: z.infer<typeof Period>) => [p.from ?? '2000-01-01', p.to ?? '2100-01-01'];

/**
 * Management P&L. Three revenue views are kept separate (§13.3):
 *  - invoiced (accrued) revenue — invoices issued in period
 *  - cash received — confirmed payments in period
 *  - earned revenue — value of services actually delivered (course price ÷ sessions × completed sessions in period, + consultations done)
 * Direct cost = specialist accruals for sessions delivered in period. Gross margin = earned − direct cost.
 */
export async function financeSummary(db: Db, orgId: string, from: string, to: string) {
  const r = await one(db, `
    with inv as (select coalesce(sum(amount_minor),0)::bigint v from invoices where organization_id=$1 and status <> 'cancelled' and issued_at::date between $2 and $3),
    cash as (select coalesce(sum(p.amount_minor),0)::bigint v from payments p join invoices i on i.id=p.invoice_id
              where i.organization_id=$1 and p.status='confirmed' and p.paid_at::date between $2 and $3),
    refunds_total as (select coalesce(sum(r.amount_minor),0)::bigint v from refunds r join payments p on p.id=r.payment_id join invoices i on i.id=p.invoice_id
              where i.organization_id=$1 and r.created_at::date between $2 and $3),
    earned_sessions as (
      select coalesce(sum(${SESSION_EARNED('ts', 'co')}),0)::bigint v
        from therapy_sessions ts join courses co on co.id=ts.course_id
       where co.organization_id=$1 and ts.status='completed' and ts.scheduled_start::date between $2 and $3),
    earned_consults as (select coalesce(sum(co.price_minor),0)::bigint v from consultations co join leads l on l.id=co.lead_id
       where l.organization_id=$1 and co.status='done' and co.scheduled_at::date between $2 and $3),
    direct_cost as (select coalesce(sum(a.amount_minor),0)::bigint v from accruals a join therapy_sessions ts on ts.id=a.session_id join courses co on co.id=ts.course_id
       where co.organization_id=$1 and a.status <> 'reversed' and ts.scheduled_start::date between $2 and $3),
    opex as (select coalesce(sum(amount_minor),0)::bigint v from expenses where organization_id=$1 and incurred_on between $2 and $3),
    receivable as (select coalesce(sum(greatest(coalesce(i.adjusted_amount_minor, i.amount_minor) - ${NET_PAID('i')}, 0)),0)::bigint v
       from invoices i where i.organization_id=$1 and i.status <> 'cancelled')
    select inv.v invoiced, cash.v cash_in, refunds_total.v refunds, earned_sessions.v + earned_consults.v earned, direct_cost.v direct_cost, opex.v opex, receivable.v receivable
      from inv, cash, refunds_total, earned_sessions, earned_consults, direct_cost, opex, receivable`, [orgId, from, to]);
  const grossMargin = r.earned - r.direct_cost;
  return {
    period: { from, to }, invoicedMinor: r.invoiced, cashInMinor: r.cash_in - r.refunds, refundsMinor: r.refunds, earnedRevenueMinor: r.earned,
    directCostMinor: r.direct_cost, grossMarginMinor: grossMargin, grossMarginPct: r.earned ? Math.round((grossMargin / r.earned) * 1000) / 10 : null,
    operatingExpensesMinor: r.opex, operatingProfitMinor: grossMargin - r.opex, receivablesMinor: r.receivable,
  };
}

export async function recomputeInvoiceStatus(db: Db, invoiceId: string) {
  const r = await one(db, `select coalesce(i.adjusted_amount_minor, i.amount_minor) as due, ${NET_PAID('i')} as paid from invoices i where id=$1`, [invoiceId]);
  const status = r.paid <= 0 && r.due > 0 ? 'issued' : r.paid >= r.due ? 'paid' : 'partially_paid';
  await q(db, `update invoices set status=$2 where id=$1 and status <> 'cancelled'`, [invoiceId, status]);
  return status;
}

export async function financeRoutes(app: FastifyInstance) {
  const db = getPool();

  // Step 8: register a payment (manual registry; no real payment gateway is connected — §13.6).
  app.post('/invoices/:id/payments', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'finance.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ amountMinor: z.number().int().positive(), method: z.enum(['kaspi_transfer', 'kaspi_pay', 'kaspi_red', 'cash', 'bank_transfer', 'card', 'other']), externalRef: z.string().max(100).optional(), paidAt: z.string().datetime().optional() }), req.body);
    return idempotent(req, reply, c, () => tx(async (t) => {
      // A-06: lock the invoice so concurrent registrations cannot exceed the balance.
      const inv = await one(t, `select * from invoices where id=$1 and organization_id=$2 for update`, [id, c.orgId]);
      if (!inv) throw hidden('invoice');
      await assertPatientAccess(t, c, inv.patient_id, 'identity');
      if (inv.status === 'cancelled') throw conflict('invoice cancelled');
      const due = inv.adjusted_amount_minor ?? inv.amount_minor;
      const paid = await one(t, `select coalesce(sum(amount_minor),0)::bigint v from payments where invoice_id=$1 and status in ('pending','confirmed')`, [id]);
      if (paid.v + b.amountMinor > due) throw badRequest('Сумма превышает остаток по счёту');
      if (b.externalRef) {
        const dup = await one(t, `select 1 from payments p join invoices i on i.id=p.invoice_id where i.organization_id=$1 and p.method=$2 and p.external_ref=$3 and p.status <> 'rejected'`, [c.orgId, b.method, b.externalRef]);
        if (dup) throw conflict('Платёж с таким номером операции уже зарегистрирован');
      }
      const p = await one(t, `insert into payments(invoice_id, amount_minor, method, external_ref, paid_at, registered_by) values ($1,$2,$3,$4,coalesce($5::timestamptz, now()),$6) returning *`,
        [id, b.amountMinor, b.method, b.externalRef ?? null, b.paidAt ?? null, c.userId]);
      await audit(t, c, 'payment.register', 'payment', p.id, { details: { amount: b.amountMinor, method: b.method } });
      return p;
    }));
  });

  // Reconciliation: finance confirms against the bank/Kaspi statement. Four-eyes: registrar ≠ confirmer (unless owner).
  app.post('/payments/:id/confirm', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.confirm');
    const { id } = req.params as { id: string };
    return tx(async (t) => {
      const p = await one(t, `select p.*, i.course_id, i.organization_id from payments p join invoices i on i.id=p.invoice_id where p.id=$1 for update of p`, [id]);
      if (!p || p.organization_id !== c.orgId) throw hidden('payment');
      if (p.status !== 'pending') throw conflict(`payment is ${p.status}`);
      if (p.registered_by === c.userId && !c.roles.includes('owner')) throw conflict('Подтверждать платёж должен другой сотрудник');
      await q(t, `update payments set status='confirmed', confirmed_by=$2, confirmed_at=now() where id=$1`, [id, c.userId]);
      const status = await recomputeInvoiceStatus(t, p.invoice_id);
      if (p.course_id) {
        const co = await one(t, `select lead_id from courses where id=$1`, [p.course_id]);
        const lead = co?.lead_id ? await one(t, `select stage_code from leads where id=$1`, [co.lead_id]) : null;
        if (lead && ['awaiting_payment', 'course_offered', 'awaiting_decision', 'consultation_done'].includes(lead.stage_code)) await moveLead(t, c, co.lead_id, 'paid');
      }
      await audit(t, c, 'payment.confirm', 'payment', id, { details: { invoiceStatus: status } });
      return { ok: true, invoiceStatus: status };
    });
  });

  app.post('/payments/:id/reject', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.confirm');
    const { id } = req.params as { id: string };
    const r = await q(db, `update payments p set status='rejected' from invoices i where i.id=p.invoice_id and i.organization_id=$2 and p.id=$1 and p.status='pending' returning p.id`, [id, c.orgId]);
    if (!r.length) throw hidden('payment');
    await audit(db, c, 'payment.reject', 'payment', id);
    return { ok: true };
  });

  app.post('/payments/:id/refunds', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'finance.confirm');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ amountMinor: z.number().int().positive(), reason: z.string().min(3) }), req.body);
    const r = await tx(async (t) => {
      const p = await one(t, `select p.*, i.organization_id from payments p join invoices i on i.id=p.invoice_id where p.id=$1 for update of p`, [id]);
      if (!p || p.organization_id !== c.orgId) throw hidden('payment');
      const already = await one(t, `select coalesce(sum(amount_minor),0)::bigint v from refunds where payment_id=$1`, [id]);
      if (p.status !== 'confirmed' || already.v + b.amountMinor > p.amount_minor) throw badRequest('Возврат больше суммы платежа');
      const r = await one(t, `insert into refunds(payment_id, amount_minor, reason, approved_by) values ($1,$2,$3,$4) returning *`, [id, b.amountMinor, b.reason, c.userId]);
      await recomputeInvoiceStatus(t, p.invoice_id);
      await audit(t, c, 'refund.create', 'refund', r.id, { details: { amount: b.amountMinor } });
      return r;
    });
    reply.status(201); return r;
  });

  app.get('/finance/payments', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read', 'finance.write');
    const qs = parse(z.object({ status: z.enum(['pending', 'confirmed', 'rejected']).optional() }), req.query);
    return q(db, `select p.*, i.number as invoice_number, i.amount_minor as invoice_amount_minor, pt.full_name as patient_name, u.full_name as registered_by_name
                    from payments p join invoices i on i.id=p.invoice_id join patients pt on pt.id=i.patient_id left join users u on u.id=p.registered_by
                   where i.organization_id=$1 ${qs.status ? 'and p.status=$2' : ''} order by p.paid_at desc limit 500`, qs.status ? [c.orgId, qs.status] : [c.orgId]);
  });

  app.get('/finance/invoices', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read', 'finance.write');
    return q(db, `select i.*, pt.full_name as patient_name,
                         coalesce((select sum(amount_minor) from payments where invoice_id=i.id and status='confirmed'),0)::bigint paid_minor
                    from invoices i join patients pt on pt.id=i.patient_id where i.organization_id=$1 order by issued_at desc limit 500`, [c.orgId]);
  });

  app.get('/finance/summary', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    const [from, to] = period(parse(Period, req.query));
    return financeSummary(db, c.orgId, from, to);
  });

  // Step 20: course margin
  app.get('/finance/course-margins', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    return q(db, `select co.id, pt.full_name as patient_name, s.name as service_name, co.status, co.is_repeat, co.sessions_planned,
                         co.price_minor - co.discount_minor as net_price_minor,
                         coalesce((select sum(p.amount_minor) from payments p join invoices i on i.id=p.invoice_id where i.course_id=co.id and p.status='confirmed'),0)::bigint as cash_minor,
                         (select count(*)::int from therapy_sessions ts where ts.course_id=co.id and ts.status='completed') as sessions_done,
                         coalesce((select sum(a.amount_minor) from accruals a where a.course_id=co.id and a.status <> 'reversed'),0)::bigint as cost_minor
                    from courses co join patients pt on pt.id=co.patient_id join services s on s.id=co.service_id
                   where co.organization_id=$1 and co.status <> 'cancelled' order by co.created_at desc`, [c.orgId]).then((rows) => rows.map((r) => {
      const earned = r.sessions_planned ? Math.floor(((r.net_price_minor * r.sessions_done) * 2 + r.sessions_planned) / (2 * r.sessions_planned)) : 0;
      return { ...r, earned_minor: earned, margin_minor: earned - r.cost_minor, margin_pct: earned ? Math.round(((earned - r.cost_minor) / earned) * 1000) / 10 : null };
    }));
  });

  app.get('/finance/specialist-margins', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    return q(db, `select sp.id, u.full_name, count(ts.id)::int as sessions_done,
                         coalesce(sum(((co.price_minor - co.discount_minor) * 2 + co.sessions_planned) / (2 * co.sessions_planned)),0)::bigint as earned_minor,
                         coalesce(sum(a.amount_minor),0)::bigint as cost_minor
                    from specialists sp join users u on u.id=sp.user_id
                    left join therapy_sessions ts on ts.specialist_id=sp.id and ts.status='completed'
                    left join courses co on co.id=ts.course_id
                    left join accruals a on a.session_id=ts.id and a.status <> 'reversed'
                   where u.organization_id=$1 group by sp.id, u.full_name order by u.full_name`, [c.orgId]);
  });

  app.post('/finance/expenses', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'finance.write');
    const b = parse(z.object({ category: z.enum(['payroll', 'advertising', 'marketing', 'it', 'ai_services', 'transport', 'legal', 'training', 'taxes', 'other']), amountMinor: z.number().int().positive(), incurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), description: z.string().max(500).optional(), leadSourceCode: z.string().optional() }), req.body);
    const src = b.leadSourceCode ? await one(db, `select id from lead_sources where organization_id=$1 and code=$2`, [c.orgId, b.leadSourceCode]) : null;
    const r = await one(db, `insert into expenses(organization_id, category, amount_minor, incurred_on, description, lead_source_id, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [c.orgId, b.category, b.amountMinor, b.incurredOn, b.description ?? null, src?.id ?? null, c.userId]);
    await audit(db, c, 'expense.create', 'expense', r.id);
    reply.status(201); return r;
  });

  app.get('/finance/expenses', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read');
    return q(db, `select * from expenses where organization_id=$1 order by incurred_on desc limit 500`, [c.orgId]);
  });

  app.get('/finance/accruals', async (req) => {
    const c = auth(req); requirePerm(c, 'finance.read', 'payout.manage');
    return q(db, `select a.*, u.full_name as specialist_name from accruals a join specialists sp on sp.id=a.specialist_id join users u on u.id=sp.user_id
                   where u.organization_id=$1 order by a.created_at desc limit 1000`, [c.orgId]);
  });

  app.post('/finance/payouts', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'payout.manage');
    const b = parse(z.object({ specialistId: z.string().uuid(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.body);
    return idempotent(req, reply, c, () => tx(async (t) => {
      // A-16: period is the SERVICE date (session start in Astana time), not the accrual row creation time.
      const rows = await q(t, `select a.id, a.amount_minor from accruals a join specialists sp on sp.id=a.specialist_id join users u on u.id=sp.user_id
                                 left join therapy_sessions ts on ts.id=a.session_id
                                 where a.specialist_id=$1 and u.organization_id=$2 and a.status in ('accrued','approved') and a.payout_id is null
                                   and (coalesce(ts.scheduled_start, a.created_at) at time zone 'Asia/Almaty')::date between $3 and $4 for update of a`, [b.specialistId, c.orgId, b.from, b.to]);
      if (!rows.length) throw conflict('Нет начислений к выплате за период');
      const total = rows.reduce((s, x) => s + x.amount_minor, 0);
      const p = await one(t, `insert into payouts(specialist_id, amount_minor, period_from, period_to, created_by) values ($1,$2,$3,$4,$5) returning *`, [b.specialistId, total, b.from, b.to, c.userId]);
      await q(t, `update accruals set payout_id=$1, status='approved' where id = any($2::uuid[])`, [p.id, rows.map((x) => x.id)]);
      await audit(t, c, 'payout.create', 'payout', p.id, { details: { total, accruals: rows.length } });
      return p;
    }));
  });

  app.post('/finance/payouts/:id/mark-paid', async (req) => {
    const c = auth(req); requirePerm(c, 'payout.manage');
    const { id } = req.params as { id: string };
    // Records that the payout was made OUTSIDE the system (bank/Kaspi). TURA OS never moves money itself.
    const r = await q(db, `update payouts po set status='paid' from specialists sp join users u on u.id=sp.user_id
                            where po.id=$1 and sp.id=po.specialist_id and u.organization_id=$2 and po.status in ('draft','approved') returning po.id`, [id, c.orgId]);
    if (!r.length) throw hidden('payout');
    await q(db, `update accruals set status='paid' where payout_id=$1`, [id]);
    await audit(db, c, 'payout.mark_paid', 'payout', id);
    return { ok: true };
  });
}
