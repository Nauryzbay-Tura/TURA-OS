-- 0008: field-level encryption support (ADR-017).
-- Immutability guards allow exactly one kind of change to locked rows: the re-encryption job
-- (session flag tura.reencrypt=on) replacing a text value with its ciphertext (prefix enc:v1:), status untouched.
-- Content stays the same; the job writes an audit_log entry with counts.

create or replace function tura_reencrypt_ok(o text, n text) returns boolean language sql immutable as $$
  select o is not distinct from n or (n like 'enc:v1:%')
$$;

create or replace function tura_guard_confirmed_report() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.report_status in ('submitted','confirmed') then raise exception 'reported session % cannot be deleted', old.id using errcode = 'P0001'; end if;
    return old;
  end if;
  if old.report_status = 'confirmed' and coalesce(current_setting('tura.reencrypt', true), '') = 'on'
     and new.report_status is not distinct from old.report_status and new.assistance_level is not distinct from old.assistance_level
     and new.adverse_event is not distinct from old.adverse_event
     and tura_reencrypt_ok(old.interventions, new.interventions) and tura_reencrypt_ok(old.patient_response, new.patient_response)
     and tura_reencrypt_ok(old.observations, new.observations) and tura_reencrypt_ok(old.safety_notes, new.safety_notes)
     and tura_reencrypt_ok(old.family_recommendations, new.family_recommendations) and tura_reencrypt_ok(old.next_plan, new.next_plan)
     and tura_reencrypt_ok(old.goals, new.goals) then
    return new;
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

create or replace function tura_guard_approved_document() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old.status = 'approved' and coalesce(current_setting('tura.reencrypt', true), '') = 'on'
     and new.status is not distinct from old.status and tura_reencrypt_ok(old.body_md, new.body_md) then
    return new;
  end if;
  if old.status = 'approved' and (tg_op = 'DELETE' or new.body_md is distinct from old.body_md or new.status is distinct from old.status) then
    raise exception 'approved document % is immutable; create a new version', old.id using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
