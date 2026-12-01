-- TURA OS — migration 0002: fixes from AUDIT_V0.1.0.md

-- A-02: audit rows must be attributable to an organisation even without an actor (public endpoints).
alter table audit_log add column organization_id uuid references organizations(id);
update audit_log a set organization_id = u.organization_id from users u where u.id = a.actor_id and a.organization_id is null;
create index on audit_log(organization_id, id desc);

-- A-05: invoice numbers — per-organisation counter row-locked inside the transaction (no count(*)+1 race, no cross-org clash).
create table invoice_counters (
  organization_id uuid not null references organizations(id),
  year int not null,
  last_value int not null default 0,
  primary key (organization_id, year)
);
alter table invoices drop constraint invoices_number_key;
alter table invoices add constraint invoices_org_number_key unique (organization_id, number);

-- A-17: early termination / adjustments without rewriting history.
alter table invoices add column adjusted_amount_minor bigint check (adjusted_amount_minor >= 0);
alter table invoices add column adjustment_reason text;
alter table courses add column cancel_reason text;
alter table courses add column cancelled_at timestamptz;

-- A-08: idempotency for money-creating POSTs.
create table idempotency_keys (
  key text not null,
  user_id uuid not null references users(id) on delete cascade,
  route text not null,
  status int not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- A-18: missing FK indexes on hot paths.
create index if not exists courses_patient_idx on courses(patient_id);
create index if not exists courses_lead_idx on courses(lead_id);
create index if not exists invoices_course_idx on invoices(course_id);
create index if not exists invoices_patient_idx on invoices(patient_id);
create index if not exists payments_invoice_idx on payments(invoice_id);
create index if not exists accruals_specialist_idx on accruals(specialist_id);
create index if not exists assignments_specialist_idx on assignments(specialist_id) where specialist_id is not null;
create index if not exists leads_patient_idx on leads(patient_id) where patient_id is not null;
create index if not exists consultations_lead_idx on consultations(lead_id);
create index if not exists tasks_assignee_open_idx on tasks(assignee_id) where done_at is null;
create index if not exists family_members_user_idx on family_members(user_id);

-- A-09: confirmed medical records are immutable at the database level (not only by API convention).
create or replace function tura_guard_signed_assessment() returns trigger language plpgsql as $$
begin
  if old.status = 'signed' then
    raise exception 'signed assessment % is immutable', old.id using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger assessments_immutable before update or delete on assessments
  for each row execute function tura_guard_signed_assessment();

create or replace function tura_guard_confirmed_report() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.report_status in ('submitted','confirmed') then raise exception 'reported session % cannot be deleted', old.id using errcode = 'P0001'; end if;
    return old;
  end if;
  if old.report_status = 'confirmed' and (
       new.interventions is distinct from old.interventions or new.patient_response is distinct from old.patient_response
    or new.assistance_level is distinct from old.assistance_level or new.observations is distinct from old.observations
    or new.safety_notes is distinct from old.safety_notes or new.adverse_event is distinct from old.adverse_event
    or new.family_recommendations is distinct from old.family_recommendations or new.next_plan is distinct from old.next_plan
    or new.report_status is distinct from old.report_status) then
    raise exception 'confirmed session report % is immutable', old.id using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger therapy_sessions_report_immutable before update or delete on therapy_sessions
  for each row execute function tura_guard_confirmed_report();

create or replace function tura_guard_approved_document() returns trigger language plpgsql as $$
begin
  if old.status = 'approved' and (tg_op = 'DELETE' or new.body_md is distinct from old.body_md or new.status is distinct from old.status) then
    raise exception 'approved document % is immutable; create a new version', old.id using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger documents_immutable before update or delete on documents
  for each row execute function tura_guard_approved_document();

create or replace function tura_guard_audit() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only' using errcode = 'P0001';
end $$;
create trigger audit_log_append_only before update or delete on audit_log
  for each row execute function tura_guard_audit();
