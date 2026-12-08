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
