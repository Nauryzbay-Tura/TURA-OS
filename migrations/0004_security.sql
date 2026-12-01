-- TURA OS — migration 0004: authentication hardening

alter table users add column mfa_enabled boolean not null default false;
alter table users add column totp_pending_secret text;           -- encrypted, during enrolment only
alter table users add column password_changed_at timestamptz not null default now();
alter table users add column must_change_password boolean not null default false;
alter table users add column locked_until timestamptz;
alter table users add column failed_logins int not null default 0;
-- users.totp_secret (from 0001) now stores the ENCRYPTED secret (AES-256-GCM, see core/crypto.ts)

create table mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz
);
create index on mfa_recovery_codes(user_id) where used_at is null;

alter table sessions_auth add column mfa_pending boolean not null default false;   -- password ok, second factor not yet
alter table sessions_auth add column last_seen_at timestamptz not null default now();

create table password_reset_tokens (
  id text primary key,                     -- sha256 of token
  user_id uuid not null references users(id) on delete cascade,
  created_by uuid references users(id),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table login_attempts (
  id bigserial primary key,
  email text not null,
  ip text,
  success boolean not null,
  at timestamptz not null default now()
);
create index on login_attempts(lower(email), at desc);
