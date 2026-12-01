-- TURA OS — migration 0005: TURA Dispatch, specialist profiles, document versions & templates

-- ── Dispatch ──
create table specialist_working_hours (
  specialist_id uuid not null references specialists(id) on delete cascade,
  weekday int not null check (weekday between 1 and 7),      -- ISO: 1 = Monday
  start_time time not null,
  end_time time not null check (end_time > start_time),
  primary key (specialist_id, weekday, start_time)
);

create table specialist_time_off (
  id uuid primary key default gen_random_uuid(),
  specialist_id uuid not null references specialists(id) on delete cascade,
  kind text not null check (kind in ('vacation','day_off','sick','restriction','training')),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index on specialist_time_off(specialist_id, starts_at);

alter table specialists add column travel_buffer_minutes int not null default 30 check (travel_buffer_minutes between 0 and 180);
alter table patients add column address text;

-- Travel time between districts (configurable, no paid map APIs). Missing pair → specialist.travel_buffer_minutes.
create table district_travel (
  organization_id uuid not null references organizations(id),
  from_district text not null,
  to_district text not null,
  minutes int not null check (minutes between 0 and 240),
  primary key (organization_id, from_district, to_district)
);

alter table therapy_sessions add column actual_start timestamptz;
alter table therapy_sessions add column actual_end timestamptz;
alter table therapy_sessions add column cancel_reason text;
alter table therapy_sessions add column is_makeup boolean not null default false;

create table session_changes (
  id bigserial primary key,
  session_id uuid not null references therapy_sessions(id),
  change text not null check (change in ('reschedule','cancel','reassign','makeup')),
  old_start timestamptz, new_start timestamptz,
  old_specialist_id uuid references specialists(id), new_specialist_id uuid references specialists(id),
  reason text not null,
  changed_by uuid references users(id),
  at timestamptz not null default now()
);
create index on session_changes(session_id);

-- ── Specialist profile ──
alter table specialists add column education text;
alter table specialists add column experience_years int check (experience_years between 0 and 70);
alter table specialists add column bio text;
alter table specialists add column photo_document_id uuid;

alter table specialist_competencies add column requested_at timestamptz;
alter table specialist_competencies add column note text;

create table specialist_documents (
  id uuid primary key default gen_random_uuid(),
  specialist_id uuid not null references specialists(id) on delete cascade,
  kind text not null check (kind in ('photo','diploma','certificate','license','training','other')),
  title text not null,
  issuer text,
  issued_on date,
  valid_until date,
  storage_key text,                 -- file in TURA storage (local dir / S3-compatible)
  mime text,
  size_bytes int,
  verified_by uuid references users(id),
  verified_at timestamptz,
  uploaded_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index on specialist_documents(specialist_id);
alter table specialists add constraint specialists_photo_fk foreign key (photo_document_id) references specialist_documents(id) on delete set null;

create table specialist_clearance_history (
  id bigserial primary key,
  specialist_id uuid not null references specialists(id),
  from_level text, to_level text not null,
  from_max_risk int, to_max_risk int not null,
  reason text not null,
  decided_by uuid not null references users(id),
  at timestamptz not null default now()
);

-- ── Documents: versions & editable templates ──
alter table documents add column version int not null default 1;
alter table documents add column previous_id uuid references documents(id);

create table document_templates (
  organization_id uuid not null references organizations(id),
  kind text not null,
  title text not null,
  intro text,                        -- text placed after the patient header
  closing text,                      -- text before the signature block
  footer text,                       -- page footer (contacts, disclaimer)
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  primary key (organization_id, kind)
);
