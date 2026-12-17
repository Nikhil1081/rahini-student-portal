-- Rahini Student Portal: self-contained schema (any Postgres 13+, including Render).
-- Safe to run more than once.

create sequence if not exists student_number_seq;

create table if not exists courses (
  id        text primary key,                       -- 'dmlt', 'otat', 'dmit', 'ddt'
  code      text not null,
  name      text not null,
  fee_inr   integer not null default 0 check (fee_inr >= 0),  -- set real fees before launch
  active    boolean not null default true
);

create table if not exists users (
  id              uuid primary key default gen_random_uuid(),
  student_id      text unique,                      -- RPMC-2026-0001 (students only)
  role            text not null default 'student' check (role in ('student', 'admissions', 'admin')),
  full_name       text not null,
  email           text not null unique,
  mobile          text not null,
  course_id       text references courses (id),
  password_hash   text not null,
  reset_code_hash text,
  reset_expires_at timestamptz,
  created_at      timestamptz not null default now()
);

create table if not exists referrals (
  id            uuid primary key default gen_random_uuid(),
  referrer_id   uuid not null references users (id) on delete cascade,
  friend_name   text not null,
  friend_mobile text not null,
  friend_email  text,
  course_id     text not null references courses (id),
  note          text,
  status        text not null default 'new' check (status in ('new', 'contacted', 'enrolled', 'closed')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists referrals_referrer_idx on referrals (referrer_id);
create index if not exists referrals_status_idx on referrals (status);

create table if not exists notices (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  body         text not null,
  audience     text not null default 'all' check (audience in ('all', 'students', 'staff')),
  created_by   uuid references users (id) on delete set null,
  published_at timestamptz not null default now()
);

create table if not exists payments (
  id                 uuid primary key default gen_random_uuid(),
  student_id         uuid not null references users (id) on delete cascade,
  course_id          text not null references courses (id),
  amount_inr         integer not null check (amount_inr > 0),
  status             text not null default 'created' check (status in ('created', 'paid', 'failed')),
  gateway_order_id   text unique,
  gateway_payment_id text unique,
  created_at         timestamptz not null default now()
);

insert into courses (id, code, name, fee_inr) values
  ('dmlt', 'DMLT', 'Diploma in Medical Laboratory Technology', 0),
  ('otat', 'OTAT', 'Operation Theatre & Anaesthesia Technology', 0),
  ('dmit', 'DMIT', 'Diploma in Medical Imaging Technology', 0),
  ('ddt',  'DDT',  'Diploma in Dialysis Technology', 0)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Referral linking: when a referred friend registers, both tables are updated.
-- ---------------------------------------------------------------------------
alter table users add column if not exists referred_by uuid references users (id) on delete set null;
alter table users add column if not exists token_version integer not null default 0;
alter table referrals add column if not exists registered_user_id uuid references users (id) on delete set null;
alter table referrals add column if not exists registered_at timestamptz;
alter table referrals drop constraint if exists referrals_status_check;
alter table referrals add constraint referrals_status_check
  check (status in ('new', 'contacted', 'registered', 'enrolled', 'closed'));
create index if not exists referrals_friend_mobile_idx on referrals (friend_mobile);
create index if not exists referrals_friend_email_idx on referrals (lower(friend_email));
create index if not exists users_referred_by_idx on users (referred_by);

-- ---------------------------------------------------------------------------
-- Row-level security. Every API request runs in a transaction that sets
-- app.ctx ('student', 'admin', 'auth' or 'system') and app.user_id.
-- With no context set, these tables return nothing (fail closed).
-- A student context can only ever see its own row, its own referrals and
-- its own payments, even if an API query forgets a WHERE clause.
-- ---------------------------------------------------------------------------
create or replace function app_ctx() returns text
  language sql stable as $$ select coalesce(current_setting('app.ctx', true), '') $$;
create or replace function app_uid() returns uuid
  language sql stable as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

alter table users enable row level security;
alter table users force row level security;
drop policy if exists users_access on users;
create policy users_access on users
  using (app_ctx() in ('admin', 'system', 'auth') or (app_ctx() = 'student' and id = app_uid()))
  with check (app_ctx() in ('admin', 'system', 'auth') or (app_ctx() = 'student' and id = app_uid()));

alter table referrals enable row level security;
alter table referrals force row level security;
drop policy if exists referrals_access on referrals;
create policy referrals_access on referrals
  using (app_ctx() in ('admin', 'system') or (app_ctx() = 'student' and referrer_id = app_uid()))
  with check (app_ctx() in ('admin', 'system') or (app_ctx() = 'student' and referrer_id = app_uid()));

alter table payments enable row level security;
alter table payments force row level security;
drop policy if exists payments_access on payments;
create policy payments_access on payments
  using (app_ctx() in ('admin', 'system') or (app_ctx() = 'student' and student_id = app_uid()))
  with check (app_ctx() in ('admin', 'system') or (app_ctx() = 'student' and student_id = app_uid()));
