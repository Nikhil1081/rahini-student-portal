-- 003: college owner role, demonstration data flags, admission tracking,
-- date fields and the editable final referral report.
-- Adds tables and columns only; deletes no data. Safe to run more than once.
-- Rollback: docs/ROLLBACK.md ("Migration 003").

-- ---------------------------------------------------------------------------
-- Roles. 'admin' + ADMIN_EMAIL = SUPER_ADMIN; 'owner' + OWNER_EMAIL = COLLEGE_OWNER.
-- The server demotes any other non-student account at start-up.
-- ---------------------------------------------------------------------------
alter table users drop constraint if exists users_role_check;
alter table users add constraint users_role_check check (role in ('student', 'admissions', 'admin', 'owner'));

alter table users add column if not exists is_demo boolean not null default false;
alter table users add column if not exists academic_year text;
alter table users add column if not exists updated_at timestamptz;
alter table users add column if not exists must_change_password boolean not null default false;
update users set updated_at = created_at where updated_at is null;
alter table users alter column updated_at set default now();
alter table users alter column updated_at set not null;
create index if not exists users_demo_role_idx on users (is_demo, role, created_at desc);

-- "Last updated" moves only when the record itself changes (not on every login).
create or replace function users_touch() returns trigger language plpgsql as $$
begin
  if (new.full_name, new.email, new.mobile_enc, new.course_id, new.status, new.academic_year, new.role, new.referral_code)
     is distinct from (old.full_name, old.email, old.mobile_enc, old.course_id, old.status, old.academic_year, old.role, old.referral_code) then
    new.updated_at := now();
  end if;
  return new;
end $$;
drop trigger if exists users_touch on users;
create trigger users_touch before update on users for each row execute function users_touch();

-- Invitation links for staff accounts (single use, like password reset links).
alter table email_tokens drop constraint if exists email_tokens_purpose_check;
alter table email_tokens add constraint email_tokens_purpose_check check (purpose in ('verify', 'reset', 'invite'));

-- ---------------------------------------------------------------------------
-- Table 2: admission tracking for every referred student.
-- ---------------------------------------------------------------------------
alter table referral_registrations add column if not exists is_demo boolean not null default false;
alter table referral_registrations add column if not exists admission_status text not null default 'interested';
alter table referral_registrations drop constraint if exists referral_registrations_admission_status_check;
alter table referral_registrations add constraint referral_registrations_admission_status_check check (admission_status in (
  'interested', 'contacted', 'follow_up_required', 'counselling_scheduled', 'counselling_completed',
  'application_submitted', 'admission_confirmed', 'not_interested', 'rejected'));
alter table referral_registrations add column if not exists interested_course_id text references courses (id);
alter table referral_registrations add column if not exists preferred_department text;
alter table referral_registrations add column if not exists enquiry_at timestamptz;
alter table referral_registrations add column if not exists follow_up_date date;
alter table referral_registrations add column if not exists admission_confirmed_at timestamptz;
alter table referral_registrations add column if not exists counsellor_remarks text;
alter table referral_registrations add column if not exists updated_at timestamptz;
alter table referral_registrations add column if not exists updated_by uuid references users (id) on delete set null;
update referral_registrations set updated_at = coalesce(decided_at, created_at) where updated_at is null;
update referral_registrations rr set interested_course_id = u.course_id
  from users u where u.id = rr.referee_id and rr.interested_course_id is null;
update referral_registrations set enquiry_at = created_at where enquiry_at is null;
alter table referral_registrations alter column updated_at set default now();
alter table referral_registrations alter column updated_at set not null;

create index if not exists rr_demo_created_idx on referral_registrations (is_demo, created_at desc);
create index if not exists rr_admission_idx on referral_registrations (admission_status, created_at desc);
create index if not exists rr_follow_up_idx on referral_registrations (follow_up_date) where follow_up_date is not null;
create index if not exists rr_referrer_admission_idx on referral_registrations (referrer_id, admission_status);

create or replace function rr_touch() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if new.admission_status = 'admission_confirmed' and old.admission_status is distinct from 'admission_confirmed' then
    new.admission_confirmed_at := coalesce(new.admission_confirmed_at, now());
  elsif new.admission_status <> 'admission_confirmed' then
    new.admission_confirmed_at := null;
  end if;
  return new;
end $$;
drop trigger if exists rr_touch on referral_registrations;
create trigger rr_touch before update on referral_registrations for each row execute function rr_touch();

-- ---------------------------------------------------------------------------
-- FINAL REFERRAL REPORT
-- referral_reports           the working copy (editable while not finalized)
-- referral_report_versions   immutable versions; a finalized version carries a frozen data snapshot
-- referral_report_history    every change, timestamped (append-only)
-- ---------------------------------------------------------------------------
create sequence if not exists report_number_seq;

create table if not exists referral_reports (
  id             uuid primary key default gen_random_uuid(),
  institution_id uuid not null default '00000000-0000-0000-0000-000000000001' references institutions (id),
  report_no      text not null unique,
  title          text not null,
  period_from    date not null,
  period_to      date not null,
  data_scope     text not null default 'real' check (data_scope in ('real', 'demo', 'all')),
  status         text not null default 'draft' check (status in ('draft', 'under_review', 'approved', 'finalized')),
  version        integer not null default 1,
  lock_version   integer not null default 0,
  content        jsonb not null default '{}'::jsonb,
  prepared_by    uuid references users (id) on delete set null,
  prepared_at    timestamptz,
  reviewed_by    uuid references users (id) on delete set null,
  reviewed_at    timestamptz,
  approved_by    uuid references users (id) on delete set null,
  approved_at    timestamptz,
  finalized_by   uuid references users (id) on delete set null,
  finalized_at   timestamptz,
  created_by     uuid references users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_by     uuid references users (id) on delete set null,
  updated_at     timestamptz not null default now(),
  constraint referral_reports_period check (period_to >= period_from)
);
create index if not exists referral_reports_updated_idx on referral_reports (updated_at desc);

create table if not exists referral_report_versions (
  id          bigint generated always as identity primary key,
  report_id   uuid not null references referral_reports (id) on delete restrict,
  version     integer not null,
  status      text not null,
  title       text not null,
  period_from date not null,
  period_to   date not null,
  data_scope  text not null,
  content     jsonb not null,
  snapshot    jsonb,             -- frozen statistics and rows (finalized versions)
  reason      text,
  label       text not null,     -- 'Saved draft', 'Submitted for review', 'Approved', 'Finalized', 'Reopened', 'Restored'
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists referral_report_versions_idx on referral_report_versions (report_id, id desc);

create table if not exists referral_report_history (
  id          bigint generated always as identity primary key,
  report_id   uuid not null references referral_reports (id) on delete restrict,
  action      text not null,
  version     integer not null,
  changes     jsonb not null default '{}'::jsonb,
  actor_id    uuid references users (id) on delete set null,
  actor_role  text not null,
  created_at  timestamptz not null default now()
);
create index if not exists referral_report_history_idx on referral_report_history (report_id, created_at desc);

-- Versions and history can be added to, never changed or removed.
create or replace function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '% rows are immutable', tg_table_name using errcode = '42501';
end $$;
drop trigger if exists referral_report_versions_immutable on referral_report_versions;
create trigger referral_report_versions_immutable before update or delete on referral_report_versions
  for each row execute function forbid_change();
drop trigger if exists referral_report_history_immutable on referral_report_history;
create trigger referral_report_history_immutable before update or delete on referral_report_history
  for each row execute function forbid_change();

-- ---------------------------------------------------------------------------
-- Row-level security for the new 'owner' context (COLLEGE_OWNER).
-- app.institution_id is set by the server from the owner's own account.
-- The owner can READ students and referrals of their institution, UPDATE
-- admission tracking, and work on reports. No deletes anywhere, no access to
-- API keys, settings, sessions, jobs, logins or the audit log (insert only).
-- ---------------------------------------------------------------------------
create or replace function app_inst() returns uuid
  language sql stable as $$ select nullif(current_setting('app.institution_id', true), '')::uuid $$;

drop policy if exists users_owner_read on users;
create policy users_owner_read on users for select
  using (app_ctx() = 'owner' and institution_id = app_inst());
drop policy if exists users_owner_self on users;
create policy users_owner_self on users for update
  using (app_ctx() = 'owner' and id = app_uid()) with check (app_ctx() = 'owner' and id = app_uid() and role = 'owner');

drop policy if exists rr_owner_read on referral_registrations;
create policy rr_owner_read on referral_registrations for select
  using (app_ctx() = 'owner' and institution_id = app_inst());
drop policy if exists rr_owner_update on referral_registrations;
create policy rr_owner_update on referral_registrations for update
  using (app_ctx() = 'owner' and institution_id = app_inst()) with check (app_ctx() = 'owner' and institution_id = app_inst());

drop policy if exists referrals_owner_read on referrals;
create policy referrals_owner_read on referrals for select
  using (app_ctx() = 'owner' and institution_id = app_inst());

drop policy if exists audit_owner_insert on audit_log;
create policy audit_owner_insert on audit_log for insert with check (app_ctx() = 'owner');

alter table referral_reports enable row level security;
alter table referral_reports force row level security;
drop policy if exists referral_reports_staff on referral_reports;
create policy referral_reports_staff on referral_reports
  using (app_ctx() in ('admin', 'system') or (app_ctx() = 'owner' and institution_id = app_inst()))
  with check (app_ctx() in ('admin', 'system') or (app_ctx() = 'owner' and institution_id = app_inst()));

alter table referral_report_versions enable row level security;
alter table referral_report_versions force row level security;
drop policy if exists referral_report_versions_staff on referral_report_versions;
create policy referral_report_versions_staff on referral_report_versions
  using (app_ctx() in ('admin', 'system') or (app_ctx() = 'owner' and exists (select 1 from referral_reports r where r.id = report_id)))
  with check (app_ctx() in ('admin', 'system') or (app_ctx() = 'owner' and exists (select 1 from referral_reports r where r.id = report_id)));

alter table referral_report_history enable row level security;
alter table referral_report_history force row level security;
drop policy if exists referral_report_history_staff on referral_report_history;
create policy referral_report_history_staff on referral_report_history
  using (app_ctx() in ('admin', 'system') or (app_ctx() = 'owner' and exists (select 1 from referral_reports r where r.id = report_id)))
  with check (app_ctx() in ('admin', 'system') or (app_ctx() = 'owner' and exists (select 1 from referral_reports r where r.id = report_id)));

insert into app_settings (key, value) values ('demo_data_last_seeded', 'null') on conflict (key) do nothing;
