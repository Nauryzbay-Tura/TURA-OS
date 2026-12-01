-- TURA OS — migration 0001: core + MVP modules
-- Money: integer minor units (tiyn, 1 KZT = 100 tiyn) in BIGINT. Never float.
-- Medical data lives in tables prefixed clinical_*/assessment*/session notes and is
-- separated from commercial data (patients = identity/contact only).

create extension if not exists pgcrypto;

-- ───────────── Core: organisations, users, roles ─────────────
create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table branches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  city text not null,
  kind text not null default 'own' check (kind in ('own','regional','partner_unit')),
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  email text not null unique,
  phone text,
  full_name text not null,
  password_hash text not null,
  locale text not null default 'ru' check (locale in ('ru','kk','en')),
  totp_secret text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table roles (
  code text primary key,
  name text not null,
  privileged boolean not null default false
);

create table role_permissions (
  role_code text not null references roles(code) on delete cascade,
  permission text not null,
  primary key (role_code, permission)
);

-- A user can hold many roles; each grant may be scoped to a branch and time-limited.
create table user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  role_code text not null references roles(code),
  branch_id uuid references branches(id),
  valid_until timestamptz,
  granted_by uuid references users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index on user_roles(user_id) where revoked_at is null;

create table sessions_auth (
  id text primary key,               -- sha256 of the random token; raw token only in cookie
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip text,
  user_agent text
);

create table audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_id uuid references users(id),
  action text not null,                -- e.g. 'patient.clinical.read', 'lead.stage.change'
  entity text not null,
  entity_id text,
  patient_id uuid,                     -- set when medical data was touched
  details jsonb not null default '{}'::jsonb,
  ip text
);
create index on audit_log(entity, entity_id);
create index on audit_log(patient_id) where patient_id is not null;

create table settings (
  organization_id uuid not null references organizations(id),
  key text not null,
  value jsonb not null,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  primary key (organization_id, key)
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index on notifications(user_id) where read_at is null;

-- ───────────── CRM ─────────────
create table lead_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  kind text not null check (kind in ('digital','referral_medical','referral_patient','marketing_partner','direct','other')),
  unique (organization_id, code)
);

create table pipeline_stages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  position int not null,
  is_terminal boolean not null default false,
  unique (organization_id, code)
);

create table partners (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  category text not null,               -- neurologist, neurosurgeon, clinic, marketing_agent …
  model text not null check (model in ('medical','institutional','marketing')),
  name text not null,
  contact text,
  referral_code text not null unique,
  user_id uuid references users(id),    -- partner portal account
  status text not null default 'prospect' check (status in ('prospect','negotiation','active','paused','ended')),
  manager_id uuid references users(id),
  -- Financial rewards are OFF by default until a lawyer approves the model (directive §14).
  financial_terms_enabled boolean not null default false,
  created_at timestamptz not null default now()
);

create table patients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  branch_id uuid not null references branches(id),
  full_name text not null,
  birth_date date,
  phone text,
  city text,
  district text,
  preferred_language text not null default 'ru',
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table leads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  branch_id uuid not null references branches(id),
  contact_name text not null,
  phone text,
  phone_normalized text,
  city text,
  district text,
  source_id uuid references lead_sources(id),
  partner_id uuid references partners(id),
  utm jsonb not null default '{}'::jsonb,
  stage_code text not null default 'new',
  manager_id uuid references users(id),
  preliminary_info text,             -- NOT medical record; free text from first contact
  next_contact_at timestamptz,
  lost_reason text,
  patient_id uuid references patients(id),
  merged_into_id uuid references leads(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on leads(organization_id, stage_code) where merged_into_id is null;
create index on leads(phone_normalized);

create table lead_stage_history (
  id bigserial primary key,
  lead_id uuid not null references leads(id),
  from_stage text,
  to_stage text not null,
  changed_by uuid references users(id),
  changed_at timestamptz not null default now(),
  comment text
);

create table referrals (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references partners(id),
  lead_id uuid not null references leads(id),
  channel text not null default 'link',   -- link / qr / e-referral
  note text,
  created_at timestamptz not null default now()
);

create table communications (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id),
  patient_id uuid references patients(id),
  channel text not null check (channel in ('phone','whatsapp','instagram','email','visit','other')),
  direction text not null check (direction in ('in','out')),
  summary text not null,
  author_id uuid references users(id),
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  title text not null,
  lead_id uuid references leads(id),
  patient_id uuid references patients(id),
  assignee_id uuid references users(id),
  due_at timestamptz,
  done_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table consents (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  kind text not null check (kind in ('personal_data','medical_treatment','family_access','media_use','ai_processing')),
  granted_by_name text not null,
  basis text not null default 'patient_consent',
  document_ref text,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  recorded_by uuid references users(id)
);

create table family_members (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  user_id uuid not null references users(id),
  relation text not null,
  consent_id uuid not null references consents(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (patient_id, user_id)
);

-- ───────────── Clinical (medical data) ─────────────
create table clinical_profiles (
  patient_id uuid primary key references patients(id),
  primary_diagnosis text,
  icd10 text,
  onset_date date,
  comorbidities text,
  history text,
  contraindications text,
  risk_level int not null default 1 check (risk_level between 1 and 3),
  red_flags text,
  responsible_physician_id uuid references users(id),
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table assessment_templates (
  code text primary key,
  name text not null,
  version int not null default 1,
  schema jsonb not null,            -- fields, min/max, scoring
  license_status text not null check (license_status in ('public_domain','free_with_attribution','to_verify','licensed')),
  license_note text
);

create table assessments (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  course_id uuid,
  kind text not null check (kind in ('baseline','interim','reassessment')),
  template_code text not null references assessment_templates(code),
  values jsonb not null,
  total numeric,
  status text not null default 'draft' check (status in ('draft','signed')),
  author_id uuid not null references users(id),
  signed_by uuid references users(id),
  signed_at timestamptz,
  created_at timestamptz not null default now()
);
create index on assessments(patient_id);

create table rehab_goals (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  course_id uuid,
  horizon text not null check (horizon in ('short','long')),
  text text not null,
  baseline text,
  target text,
  review_date date,
  gas_score int check (gas_score between -2 and 2),
  status text not null default 'active' check (status in ('active','achieved','partially','not_achieved','revised')),
  revision_reason text,
  responsible_id uuid references users(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table treatment_plans (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  summary text not null,
  approaches text,
  precautions text,
  status text not null default 'draft' check (status in ('draft','approved')),
  author_id uuid not null references users(id),
  approved_by uuid references users(id),
  created_at timestamptz not null default now()
);

-- ───────────── Specialists & Academy-lite ─────────────
create table specialists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id),
  branch_id uuid not null references branches(id),
  profession text not null check (profession in ('instructor','physical_therapist','physician','speech_therapist')),
  tura_level text not null default 'associate' check (tura_level in ('associate','practitioner','advanced','clinical_lead','medical_director')),
  max_risk_level int not null default 1 check (max_risk_level between 1 and 3),
  districts text[] not null default '{}',
  languages text[] not null default '{ru}',
  max_active_courses int not null default 4,
  quality_score numeric not null default 0.5 check (quality_score between 0 and 1),
  employment text not null default 'contractor' check (employment in ('staff','contractor','partner_team')),
  is_active boolean not null default true
);

create table competencies (
  code text primary key,
  name text not null
);

create table specialist_competencies (
  specialist_id uuid not null references specialists(id),
  competency_code text not null references competencies(code),
  verified_by uuid references users(id),   -- manual confirmation required (§16)
  verified_at timestamptz,
  valid_until date,
  primary key (specialist_id, competency_code)
);

-- ───────────── Services, courses, sessions ─────────────
create table services (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  kind text not null check (kind in ('consultation','course','addon','b2b','training')),
  sessions_count int not null default 1,
  price_minor bigint not null check (price_minor >= 0),
  default_payout_per_session_minor bigint not null default 0,
  is_active boolean not null default true,
  unique (organization_id, code)
);

create table courses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  patient_id uuid not null references patients(id),
  service_id uuid not null references services(id),
  previous_course_id uuid references courses(id),
  lead_id uuid references leads(id),
  sessions_planned int not null check (sessions_planned > 0),
  price_minor bigint not null check (price_minor >= 0),
  discount_minor bigint not null default 0 check (discount_minor >= 0),
  status text not null default 'planned' check (status in ('planned','active','reassessment','completed','cancelled')),
  is_repeat boolean not null default false,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check (discount_minor <= price_minor)
);
alter table assessments add constraint assessments_course_fk foreign key (course_id) references courses(id);
alter table rehab_goals add constraint goals_course_fk foreign key (course_id) references courses(id);

create table consultations (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id),
  patient_id uuid references patients(id),
  physician_id uuid not null references users(id),
  scheduled_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','done','cancelled','no_show')),
  price_minor bigint not null default 0,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table assignments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references courses(id),
  rehab_type text not null,
  required_competencies text[] not null default '{}',
  complexity int not null default 1 check (complexity between 1 and 3),
  risk_level int not null default 1 check (risk_level between 1 and 3),
  district text,
  preferred_schedule text,           -- e.g. 'weekdays 10:00'
  start_date date,
  session_time time,
  session_minutes int not null default 60,
  sessions_count int not null,
  payout_per_session_minor bigint not null check (payout_per_session_minor >= 0),
  needs_supervision boolean not null default false,
  requirements text,
  status text not null default 'created' check (status in
    ('created','clinically_reviewed','published','offered','accepted','assigned','active','suspended','replacement_needed','completed','cancelled')),
  specialist_id uuid references specialists(id),
  reviewed_by uuid references users(id),
  confirmed_by uuid references users(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
-- No two live assignments for one course.
create unique index assignments_one_live_per_course on assignments(course_id)
  where status not in ('completed','cancelled','replacement_needed');

create table assignment_offers (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references assignments(id),
  specialist_id uuid not null references specialists(id),
  score numeric not null,
  explanation jsonb not null,
  status text not null default 'offered' check (status in ('offered','accepted','declined','withdrawn','confirmed')),
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (assignment_id, specialist_id)
);

create table therapy_sessions (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references courses(id),
  assignment_id uuid references assignments(id),
  specialist_id uuid not null references specialists(id),
  seq int not null,
  scheduled_start timestamptz not null,
  scheduled_end timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','completed','cancelled','stopped')),
  -- clinical report (medical data)
  goals text,
  interventions text,
  patient_response text,
  assistance_level text,
  observations text,
  safety_notes text,
  adverse_event boolean not null default false,
  family_recommendations text,
  next_plan text,
  report_status text not null default 'none' check (report_status in ('none','draft','submitted','confirmed')),
  report_version int not null default 0,
  reported_at timestamptz,
  confirmed_by uuid references users(id),
  confirmed_at timestamptz,
  unique (course_id, seq)
);
create index on therapy_sessions(specialist_id, scheduled_start);

create table session_report_history (
  id bigserial primary key,
  session_id uuid not null references therapy_sessions(id),
  version int not null,
  snapshot jsonb not null,
  author_id uuid references users(id),
  at timestamptz not null default now()
);

create table incidents (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  session_id uuid references therapy_sessions(id),
  reported_by uuid not null references users(id),
  severity text not null check (severity in ('low','moderate','high','critical')),
  description text not null,
  session_stopped boolean not null default false,
  status text not null default 'open' check (status in ('open','reviewed','closed')),
  reviewed_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  course_id uuid references courses(id),
  kind text not null check (kind in ('initial_conclusion','repeat_conclusion','rehab_plan','course_report','family_recommendations','referrer_letter')),
  title text not null,
  body_md text not null,
  status text not null default 'draft' check (status in ('draft','approved')),
  visible_to_family boolean not null default false,
  author_id uuid not null references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

-- ───────────── Finance (management accounting) ─────────────
create table invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  patient_id uuid not null references patients(id),
  course_id uuid references courses(id),
  consultation_id uuid references consultations(id),
  number text not null unique,
  amount_minor bigint not null check (amount_minor >= 0),
  status text not null default 'issued' check (status in ('issued','partially_paid','paid','cancelled')),
  issued_at timestamptz not null default now(),
  created_by uuid references users(id)
);

create table payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id),
  amount_minor bigint not null check (amount_minor > 0),
  method text not null check (method in ('kaspi_transfer','kaspi_pay','kaspi_red','cash','bank_transfer','card','other')),
  external_ref text,
  paid_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','confirmed','rejected')),
  registered_by uuid references users(id),
  confirmed_by uuid references users(id),
  confirmed_at timestamptz
);

create table refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments(id),
  amount_minor bigint not null check (amount_minor > 0),
  reason text not null,
  approved_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table accruals (
  id uuid primary key default gen_random_uuid(),
  specialist_id uuid not null references specialists(id),
  session_id uuid unique references therapy_sessions(id),  -- one accrual per session
  course_id uuid references courses(id),
  amount_minor bigint not null,
  kind text not null default 'per_session' check (kind in ('per_session','per_course','bonus','supervision','adjustment')),
  status text not null default 'accrued' check (status in ('accrued','approved','paid','reversed')),
  payout_id uuid,
  created_at timestamptz not null default now()
);

create table payouts (
  id uuid primary key default gen_random_uuid(),
  specialist_id uuid not null references specialists(id),
  amount_minor bigint not null,
  period_from date not null,
  period_to date not null,
  status text not null default 'draft' check (status in ('draft','approved','paid')),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
alter table accruals add constraint accruals_payout_fk foreign key (payout_id) references payouts(id);

create table expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  branch_id uuid references branches(id),
  category text not null check (category in ('payroll','advertising','marketing','it','ai_services','transport','legal','training','taxes','other')),
  amount_minor bigint not null check (amount_minor > 0),
  incurred_on date not null,
  description text,
  lead_source_id uuid references lead_sources(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
