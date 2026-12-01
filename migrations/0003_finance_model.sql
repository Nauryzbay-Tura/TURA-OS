-- TURA OS — migration 0003: management accounting model (periods, profit centres, budgets, compensation) + fact views

create table profit_centers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  branch_id uuid unique references branches(id),          -- null = corporate / shared-cost centre
  code text not null,
  name text not null,
  kind text not null default 'branch' check (kind in ('branch','partner_unit','corporate')),
  unique (organization_id, code)
);
insert into profit_centers(organization_id, branch_id, code, name, kind)
  select organization_id, id, 'BR-' || left(id::text, 8), name, case when kind = 'partner_unit' then 'partner_unit' else 'branch' end from branches;
insert into profit_centers(organization_id, code, name, kind)
  select id, 'CORP', 'Корпоративный центр (общие расходы)', 'corporate' from organizations;

alter table expenses add column profit_center_id uuid references profit_centers(id);

create table financial_periods (
  organization_id uuid not null references organizations(id),
  period date not null check (extract(day from period) = 1),   -- first day of month
  status text not null default 'open' check (status in ('open','closed')),
  closed_by uuid references users(id),
  closed_at timestamptz,
  snapshot jsonb,                                              -- P&L frozen at closing
  primary key (organization_id, period)
);

create table budgets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period date not null check (extract(day from period) = 1),
  profit_center_id uuid references profit_centers(id),         -- null = whole organisation
  metric text not null check (metric in ('earned_revenue','cash_in','direct_cost','opex','marketing','new_paying_patients','sessions')),
  planned bigint not null,                                      -- minor units for money metrics, count otherwise
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique nulls not distinct (organization_id, period, profit_center_id, metric)
);

-- Configurable remuneration. Never updated in place: a change = new row with a new valid_from (history kept).
create table compensation_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  specialist_id uuid references specialists(id),               -- null = default for everyone
  service_id uuid references services(id),                     -- null = any service
  model text not null check (model in ('per_session','per_course','percent_of_session','hourly')),
  amount_minor bigint check (amount_minor >= 0),               -- per_session / per_course / hourly rate
  percent_bp int check (percent_bp between 0 and 10000),       -- basis points for percent_of_session
  valid_from date not null default current_date,
  valid_to date,
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check ((model = 'percent_of_session') = (percent_bp is not null)),
  check ((model <> 'percent_of_session') = (amount_minor is not null))
);
alter table accruals add column compensation_plan_id uuid references compensation_plans(id);
alter table accruals add column service_date date;
update accruals a set service_date = (ts.scheduled_start at time zone 'Asia/Almaty')::date from therapy_sessions ts where ts.id = a.session_id;

-- ── Fact views: single source for every metric (see docs/METRICS.md) ──
create or replace view v_course_lead as
  select co.id as course_id,
         coalesce(co.lead_id, (select l.id from leads l where l.patient_id = co.patient_id order by l.created_at limit 1)) as lead_id
    from courses co;

create or replace view v_session_facts as
  select ts.id as session_id, co.organization_id, p.branch_id, co.id as course_id, co.patient_id, ts.specialist_id, co.service_id, co.is_repeat,
         l.source_id, l.partner_id,
         (ts.scheduled_start at time zone 'Asia/Almaty')::date as service_date, ts.status,
         case when ts.status = 'completed' then
           ((co.price_minor - co.discount_minor) / co.sessions_planned) + case when ts.seq <= ((co.price_minor - co.discount_minor) % co.sessions_planned) then 1 else 0 end
         else 0 end::bigint as earned_minor,
         coalesce((select sum(a.amount_minor) from accruals a where a.session_id = ts.id and a.status <> 'reversed'), 0)::bigint as cost_minor
    from therapy_sessions ts join courses co on co.id = ts.course_id join patients p on p.id = co.patient_id
    left join v_course_lead vl on vl.course_id = co.id left join leads l on l.id = vl.lead_id;

create or replace view v_consult_facts as
  select c.id as consultation_id, l.organization_id, l.branch_id, c.patient_id, c.physician_id, l.source_id, l.partner_id,
         (c.scheduled_at at time zone 'Asia/Almaty')::date as service_date, c.price_minor as earned_minor
    from consultations c join leads l on l.id = c.lead_id where c.status = 'done';

-- Per-course accruals (model per_course) are a direct cost of the course on its completion date.
create or replace view v_course_cost_facts as
  select a.id as accrual_id, co.organization_id, p.branch_id, co.id as course_id, co.service_id, co.is_repeat, a.specialist_id, l.source_id,
         coalesce(a.service_date, (co.completed_at at time zone 'Asia/Almaty')::date) as service_date, a.amount_minor as cost_minor
    from accruals a join courses co on co.id = a.course_id join patients p on p.id = co.patient_id
    left join v_course_lead vl on vl.course_id = co.id left join leads l on l.id = vl.lead_id
   where a.session_id is null and a.status <> 'reversed';

create or replace view v_cash_facts as
  select p.id as ref_id, 'payment' as kind, i.organization_id, pt.branch_id, i.patient_id, i.course_id, co.service_id, l.source_id,
         (p.paid_at at time zone 'Asia/Almaty')::date as cash_date, p.amount_minor
    from payments p join invoices i on i.id = p.invoice_id join patients pt on pt.id = i.patient_id
    left join courses co on co.id = i.course_id left join v_course_lead vl on vl.course_id = co.id
    left join leads l on l.id = coalesce(vl.lead_id, (select l2.id from leads l2 where l2.patient_id = i.patient_id order by l2.created_at limit 1))
   where p.status = 'confirmed'
  union all
  select r.id, 'refund', i.organization_id, pt.branch_id, i.patient_id, i.course_id, co.service_id, l.source_id,
         (r.created_at at time zone 'Asia/Almaty')::date, -r.amount_minor
    from refunds r join payments p on p.id = r.payment_id join invoices i on i.id = p.invoice_id join patients pt on pt.id = i.patient_id
    left join courses co on co.id = i.course_id left join v_course_lead vl on vl.course_id = co.id
    left join leads l on l.id = coalesce(vl.lead_id, (select l2.id from leads l2 where l2.patient_id = i.patient_id order by l2.created_at limit 1));

-- Course balance (state). V = amount due, D = delivered value, P = net cash received.
create or replace view v_course_balance as
  select co.id as course_id, co.organization_id, p.branch_id, co.patient_id, co.service_id, co.status, co.is_repeat,
         coalesce((select sum(coalesce(i.adjusted_amount_minor, i.amount_minor)) from invoices i where i.course_id = co.id and i.status <> 'cancelled'), 0)::bigint as due_minor,
         coalesce((select sum(f.earned_minor) from v_session_facts f where f.course_id = co.id), 0)::bigint as delivered_minor,
         coalesce((select sum(c.amount_minor) from v_cash_facts c where c.course_id = co.id), 0)::bigint as paid_minor
    from courses co join patients p on p.id = co.patient_id;

-- First confirmed course payment per patient = the moment a patient becomes "paying" (CAC denominator, cohorts).
create or replace view v_patient_first_payment as
  select i.patient_id, i.organization_id, min((p.paid_at at time zone 'Asia/Almaty')::date) as first_paid_on
    from payments p join invoices i on i.id = p.invoice_id
   where p.status = 'confirmed' and i.course_id is not null
   group by i.patient_id, i.organization_id;

create or replace view v_patient_source as
  select pt.id as patient_id, (select l.source_id from leads l where l.patient_id = pt.id order by l.created_at limit 1) as source_id,
         (select l.partner_id from leads l where l.patient_id = pt.id order by l.created_at limit 1) as partner_id
    from patients pt;
