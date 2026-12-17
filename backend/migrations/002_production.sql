-- 002: production upgrade. Adds tables and columns only; deletes no data.
-- Safe to run more than once. Rollback: see docs/ROLLBACK.md.

-- ---------------------------------------------------------------------------
-- Tenancy scaffolding (disabled unless MULTI_TENANT_ENABLED=true). Every row
-- belongs to the default institution today.
-- ---------------------------------------------------------------------------
create table if not exists institutions (
  id          uuid primary key default '00000000-0000-0000-0000-000000000001'::uuid,
  slug        text not null unique,
  name        text not null,
  settings    jsonb not null default '{}'::jsonb,
  student_limit integer,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
insert into institutions (id, slug, name)
values ('00000000-0000-0000-0000-000000000001', 'rahini', 'Rahini Paramedical College')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Users: encrypted mobile, referral codes, verification, lockout, MFA.
-- ---------------------------------------------------------------------------
alter table users add column if not exists institution_id uuid not null default '00000000-0000-0000-0000-000000000001' references institutions (id);
alter table users add column if not exists status text not null default 'active';
alter table users drop constraint if exists users_status_check;
alter table users add constraint users_status_check check (status in ('active', 'suspended'));
alter table users add column if not exists mobile_enc text;
alter table users add column if not exists mobile_bidx text;
alter table users alter column mobile drop not null;
alter table users add column if not exists referral_code text;
alter table users add column if not exists email_verified_at timestamptz;
alter table users add column if not exists last_login_at timestamptz;
alter table users add column if not exists failed_logins integer not null default 0;
alter table users add column if not exists locked_until timestamptz;
alter table users add column if not exists password_changed_at timestamptz;
alter table users add column if not exists mfa_secret_enc text;
alter table users add column if not exists mfa_pending_secret_enc text;
alter table users add column if not exists mfa_enabled_at timestamptz;
alter table users add column if not exists mfa_last_step bigint;
alter table users add column if not exists reset_requested_at timestamptz;
alter table users add column if not exists verify_requested_at timestamptz;
create unique index if not exists users_referral_code_key on users (referral_code);
create index if not exists users_mobile_bidx_idx on users (mobile_bidx);
create index if not exists users_role_created_idx on users (role, created_at desc);
create index if not exists users_name_trgm_idx on users (lower(full_name) text_pattern_ops);
create index if not exists users_status_idx on users (status);

-- ---------------------------------------------------------------------------
-- Referral leads (the existing "refer a friend" form): encrypted contacts.
-- ---------------------------------------------------------------------------
alter table referrals add column if not exists institution_id uuid not null default '00000000-0000-0000-0000-000000000001' references institutions (id);
alter table referrals add column if not exists friend_mobile_enc text;
alter table referrals add column if not exists friend_mobile_bidx text;
alter table referrals add column if not exists friend_email_enc text;
alter table referrals add column if not exists friend_email_bidx text;
alter table referrals alter column friend_mobile drop not null;
create index if not exists referrals_friend_mobile_bidx_idx on referrals (friend_mobile_bidx);
create index if not exists referrals_friend_email_bidx_idx on referrals (friend_email_bidx);
create index if not exists referrals_created_idx on referrals (created_at desc);

-- ---------------------------------------------------------------------------
-- Referral registrations: one row per student who joined through a referral.
-- This is Table 2; counts in Table 1 come from it.
-- ---------------------------------------------------------------------------
create table if not exists referral_registrations (
  id             uuid primary key default gen_random_uuid(),
  institution_id uuid not null default '00000000-0000-0000-0000-000000000001' references institutions (id),
  referee_id     uuid not null references users (id) on delete cascade,
  referrer_id    uuid not null references users (id) on delete cascade,
  code_used      text,
  source         text not null default 'code' check (source in ('code', 'lead_match', 'legacy')),
  lead_id        uuid references referrals (id) on delete set null,
  status         text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by     uuid references users (id) on delete set null,
  decided_at     timestamptz,
  decision_note  text,
  created_at     timestamptz not null default now(),
  constraint referral_registrations_one_per_student unique (referee_id),
  constraint referral_registrations_no_self check (referee_id <> referrer_id)
);
create index if not exists referral_registrations_referrer_idx on referral_registrations (referrer_id, status);
create index if not exists referral_registrations_created_idx on referral_registrations (created_at desc);
create index if not exists referral_registrations_status_idx on referral_registrations (status, created_at desc);

-- Students who were linked by the old referred_by column become Table 2 rows.
insert into referral_registrations (referee_id, referrer_id, source, status, created_at)
select u.id, u.referred_by, 'legacy', 'pending', u.created_at
from users u
where u.referred_by is not null and u.referred_by <> u.id
on conflict (referee_id) do nothing;

-- ---------------------------------------------------------------------------
-- Sessions (refresh tokens, stored hashed), email tokens, login history.
-- ---------------------------------------------------------------------------
create table if not exists auth_sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  family_id    uuid not null,
  token_hash   text not null unique,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_used_at timestamptz,
  rotated_at   timestamptz,
  revoked_at   timestamptz,
  ip           inet,
  user_agent   text
);
create index if not exists auth_sessions_user_idx on auth_sessions (user_id) where revoked_at is null;
create index if not exists auth_sessions_family_idx on auth_sessions (family_id);
create index if not exists auth_sessions_expires_idx on auth_sessions (expires_at);

create table if not exists email_tokens (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  purpose     text not null check (purpose in ('verify', 'reset')),
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists email_tokens_user_idx on email_tokens (user_id, purpose, created_at desc);

create table if not exists login_events (
  id          bigint generated always as identity primary key,
  user_id     uuid references users (id) on delete cascade,
  email_bidx  text,
  success     boolean not null,
  reason      text,
  ip          inet,
  user_agent  text,
  new_device  boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists login_events_user_idx on login_events (user_id, created_at desc);
create index if not exists login_events_created_idx on login_events (created_at desc);

-- Per-email throttle that also covers emails with no account (no enumeration).
create table if not exists login_throttle (
  email_bidx   text primary key,
  failures     integer not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz
);

-- ---------------------------------------------------------------------------
-- Background jobs (email queue), idempotency, audit, monitoring.
-- ---------------------------------------------------------------------------
create table if not exists jobs (
  id           bigint generated always as identity primary key,
  kind         text not null,
  priority     smallint not null default 5,         -- 1 = most urgent (password reset, verification)
  payload      jsonb not null default '{}'::jsonb,
  status       text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'blocked')),
  attempts     integer not null default 0,
  max_attempts integer not null default 8,
  run_at       timestamptz not null default now(),
  locked_at    timestamptz,
  last_error   text,
  dedupe_key   text,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index if not exists jobs_ready_idx on jobs (priority, run_at) where status = 'queued';
create index if not exists jobs_status_idx on jobs (status, created_at desc);
create unique index if not exists jobs_dedupe_idx on jobs (dedupe_key) where dedupe_key is not null and status in ('queued', 'running');

create table if not exists email_log (
  id          bigint generated always as identity primary key,
  job_id      bigint,
  template    text not null,
  to_bidx     text,
  status      text not null check (status in ('sent', 'failed')),
  provider_id text,
  error       text,
  created_at  timestamptz not null default now()
);
create index if not exists email_log_created_idx on email_log (created_at desc);

create table if not exists idempotency_keys (
  scope        text not null,
  key          text not null,
  status       text not null default 'processing' check (status in ('processing', 'done')),
  http_status  integer,
  response     jsonb,
  created_at   timestamptz not null default now(),
  primary key (scope, key)
);
create index if not exists idempotency_keys_created_idx on idempotency_keys (created_at);

create table if not exists audit_log (
  id          bigint generated always as identity primary key,
  actor_id    uuid,
  actor       text not null,
  action      text not null,
  target_type text,
  target_id   text,
  ip          inet,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_log_created_idx on audit_log (created_at desc);
create index if not exists audit_log_action_idx on audit_log (action, created_at desc);

create table if not exists metrics_minute (
  ts             timestamptz primary key,
  requests       integer not null,
  errors_5xx     integer not null,
  errors_4xx     integer not null,
  rejected       integer not null default 0,
  avg_ms         real,
  p50_ms         real,
  p95_ms         real,
  p99_ms         real,
  active_users   integer not null default 0,
  max_inflight   integer not null default 0,
  pool_total     integer,
  pool_waiting   integer,
  rss_mb         real,
  cpu_pct        real
);

create table if not exists error_log (
  id          bigint generated always as identity primary key,
  route       text,
  message     text not null,
  request_id  text,
  created_at  timestamptz not null default now()
);
create index if not exists error_log_created_idx on error_log (created_at desc);

create table if not exists alerts (
  id          bigint generated always as identity primary key,
  kind        text not null,
  severity    text not null default 'warning' check (severity in ('info', 'warning', 'critical')),
  message     text not null,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists alerts_open_idx on alerts (kind) where resolved_at is null;

create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
insert into app_settings (key, value) values
  ('referral_program_enabled', 'true'),
  ('require_verified_email_for_approval', 'false'),
  ('notify_admin_on_registration', 'true')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Application-issued API keys for backend services and integrations.
-- Only a SHA-256 hash is stored; the full key is shown once at creation.
-- ---------------------------------------------------------------------------
create table if not exists api_keys (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  prefix         text not null unique,
  key_hash       bytea not null unique,
  last4          text not null,
  scopes         text[] not null default '{}',
  created_by     uuid references users (id) on delete set null,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz,
  revoked_at     timestamptz,
  revoked_reason text,
  rotated_from   uuid references api_keys (id) on delete set null,
  last_used_at   timestamptz,
  last_used_ip   inet,
  rate_per_minute integer not null default 120,
  constraint api_keys_hash_length check (octet_length(key_hash) = 32)
);

create table if not exists api_key_daily (
  day        date not null,
  key_id     uuid not null references api_keys (id) on delete cascade,
  requests   integer not null default 0,
  errors     integer not null default 0,
  denied     integer not null default 0,
  primary key (day, key_id)
);

create or replace function notify_api_key_change() returns trigger language plpgsql as $$
begin
  perform pg_notify('api_key_changed', encode(new.key_hash, 'hex'));
  return new;
end $$;
drop trigger if exists api_keys_notify on api_keys;
create trigger api_keys_notify after update on api_keys for each row execute function notify_api_key_change();

-- ---------------------------------------------------------------------------
-- Row-level security on the new tables. Students reach only their own rows;
-- everything else is admin or system (server internals) only.
-- ---------------------------------------------------------------------------
alter table referral_registrations enable row level security;
alter table referral_registrations force row level security;
drop policy if exists referral_registrations_access on referral_registrations;
create policy referral_registrations_access on referral_registrations
  using (app_ctx() in ('admin', 'system') or (app_ctx() = 'student' and (referrer_id = app_uid() or referee_id = app_uid())))
  with check (app_ctx() in ('admin', 'system'));

alter table auth_sessions enable row level security;
alter table auth_sessions force row level security;
drop policy if exists auth_sessions_access on auth_sessions;
create policy auth_sessions_access on auth_sessions
  using (app_ctx() in ('admin', 'system', 'auth') or (app_ctx() = 'student' and user_id = app_uid()))
  with check (app_ctx() in ('admin', 'system', 'auth') or (app_ctx() = 'student' and user_id = app_uid()));

do $$
declare t text;
begin
  foreach t in array array['email_tokens', 'login_events', 'login_throttle', 'jobs', 'email_log', 'idempotency_keys',
                           'audit_log', 'metrics_minute', 'error_log', 'alerts', 'app_settings', 'api_keys', 'api_key_daily']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %I on %I', t || '_access', t);
    execute format($p$create policy %I on %I using (app_ctx() in ('admin', 'system', 'auth')) with check (app_ctx() in ('admin', 'system', 'auth'))$p$, t || '_access', t);
  end loop;
end $$;
