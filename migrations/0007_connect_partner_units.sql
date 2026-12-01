-- TURA OS — migration 0007: TURA Connect (partner CRM, agreements, secure sharing) + TURA Partner (units, distributable profit)

-- ── Connect ──
alter table partners add column specialty text;
alter table partners add column organization_name text;     -- clinic / hospital the expert works at
alter table partners add column city text;
alter table partners add column phone text;
alter table partners add column email text;
alter table partners add column notes text;
alter table partners add column parent_partner_id uuid references partners(id);   -- doctor → clinic

create table partner_interactions (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references partners(id),
  kind text not null check (kind in ('call','meeting','message','event','negotiation','visit')),
  summary text not null,
  happened_at timestamptz not null default now(),
  next_step text,
  next_step_at timestamptz,
  task_id uuid references tasks(id),
  author_id uuid not null references users(id),
  created_at timestamptz not null default now()
);
create index on partner_interactions(partner_id, happened_at desc);

create table partner_agreements (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references partners(id),
  kind text not null check (kind in ('cooperation','information_exchange','marketing_services','b2b_services','event')),
  number text,
  starts_on date not null,
  ends_on date,
  status text not null default 'draft' check (status in ('draft','active','ended','terminated')),
  commercial boolean not null default false,     -- involves money flows to/from the partner
  terms text,
  legal_approved_by uuid references users(id),
  legal_approved_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  -- commercial agreements can never be active without a recorded legal approval
  check (not (commercial and status = 'active' and legal_approved_at is null))
);

alter table consents drop constraint consents_kind_check;
alter table consents add constraint consents_kind_check check (kind in ('personal_data','medical_treatment','family_access','media_use','ai_processing','referrer_sharing'));

create table document_shares (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id),
  partner_id uuid not null references partners(id),
  consent_id uuid not null references consents(id),
  shared_by uuid not null references users(id),
  shared_at timestamptz not null default now(),
  revoked_at timestamptz,
  first_accessed_at timestamptz,
  unique (document_id, partner_id)
);

alter table expenses add column partner_id uuid references partners(id);   -- channel development cost

-- ── Partner units: agreements & period results ──
create table unit_agreements (
  id uuid primary key default gen_random_uuid(),
  profit_center_id uuid not null references profit_centers(id),
  partner_user_id uuid references users(id),
  partner_name text not null,
  role text not null default 'unit_head',
  share_bp int not null check (share_bp between 0 and 10000),       -- share of DISTRIBUTABLE profit (not revenue)
  reserve_bp int not null default 1000 check (reserve_bp between 0 and 10000),
  include_shared_costs boolean not null default true,
  personal_clinical_work_paid_separately boolean not null default true,
  valid_from date not null,
  valid_to date,
  terms text,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now()
);

create table unit_period_results (
  id uuid primary key default gen_random_uuid(),
  profit_center_id uuid not null references profit_centers(id),
  period date not null check (extract(day from period) = 1),
  agreement_id uuid references unit_agreements(id),
  snapshot jsonb not null,
  partner_share_minor bigint not null default 0,
  status text not null default 'draft' check (status in ('draft','approved')),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (profit_center_id, period)
);
