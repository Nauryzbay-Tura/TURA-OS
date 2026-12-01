-- TURA OS — migration 0006: structured session report, retention, feedback, supervision, quality

-- ── Structured quick report ──
create table report_categories (
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  position int not null default 100,
  is_active boolean not null default true,
  primary key (organization_id, code)
);
alter table therapy_sessions add column structured jsonb;          -- see marketplace/report.ts for schema
alter table therapy_sessions add column safety_alert boolean not null default false;
alter table treatment_plans add column required_metrics text[] not null default '{}';  -- e.g. {bp,hr,spo2}

-- ── Retention: clinical outcome decisions & flags ──
create table course_outcomes (
  course_id uuid primary key references courses(id),
  decision text not null check (decision in ('next_course_recommended','self_program','goals_achieved','paused','declined','referred_elsewhere')),
  non_renewal_reason text check (non_renewal_reason in ('price','result_achieved','health','hospitalization','moved','dissatisfied','schedule','other')),
  patient_agreed boolean,                -- patient's / family's consent to a next course
  goals_note text,
  decided_by uuid not null references users(id),
  decided_at timestamptz not null default now()
);

create table retention_flags (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  patient_id uuid not null references patients(id),
  course_id uuid references courses(id),
  kind text not null check (kind in ('three_left','one_left','no_reassessment','awaiting_clinical_decision','next_course_recommended','awaiting_feedback','completed','self_program')),
  status text not null default 'open' check (status in ('open','resolved')),
  task_id uuid references tasks(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index retention_flags_open_uq on retention_flags(course_id, kind) where status = 'open';

create table patient_feedback (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  course_id uuid references courses(id),
  specialist_id uuid references specialists(id),
  rating int not null check (rating between 1 and 5),
  text text,
  author_id uuid not null references users(id),
  created_at timestamptz not null default now()
);

create table supervision_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  specialist_id uuid not null references specialists(id),
  patient_id uuid references patients(id),
  question text not null,
  urgency text not null default 'normal' check (urgency in ('normal','urgent')),
  status text not null default 'open' check (status in ('open','answered','closed')),
  answer text,
  answered_by uuid references users(id),
  created_at timestamptz not null default now(),
  answered_at timestamptz
);

-- plan change history: plans are versioned like documents
alter table treatment_plans add column version int not null default 1;
alter table treatment_plans add column previous_id uuid references treatment_plans(id);
alter table treatment_plans add column change_reason text;
