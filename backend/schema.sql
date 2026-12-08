-- Rahini Student Portal: initial schema for Supabase (Postgres)
-- Run in the Supabase SQL editor, or as a migration.
-- Roles: student | admissions | admin. Students only see their own data (row-level security).

create extension if not exists "pgcrypto";

-- ---------- Types ----------
create type user_role as enum ('student', 'admissions', 'admin');
create type referral_status as enum ('new', 'contacted', 'enrolled', 'closed');
create type payment_status as enum ('created', 'paid', 'failed', 'refunded');
create type notice_audience as enum ('all', 'students', 'staff');

-- ---------- Tables ----------
create table courses (
  id          text primary key,              -- 'dmlt', 'otat', 'dmit', 'ddt'
  code        text not null,
  name        text not null,
  fee_inr     integer not null default 0 check (fee_inr >= 0),  -- set real fees before launch
  active      boolean not null default true
);

create sequence student_number_seq;

create table profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  student_id  text unique,                   -- e.g. RPMC-2026-0001 (students only)
  role        user_role not null default 'student',
  full_name   text not null,
  mobile      text,
  email       text,
  course_id   text references courses (id),
  created_at  timestamptz not null default now()
);

create table referrals (
  id            uuid primary key default gen_random_uuid(),
  referrer_id   uuid not null references profiles (id) on delete cascade,
  friend_name   text not null,
  friend_mobile text not null,
  friend_email  text,
  course_id     text not null references courses (id),
  note          text,
  status        referral_status not null default 'new',
  assigned_to   uuid references profiles (id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index referrals_referrer_idx on referrals (referrer_id);
create index referrals_status_idx on referrals (status);

create table notices (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  body         text not null,
  audience     notice_audience not null default 'all',
  published_at timestamptz not null default now(),
  created_by   uuid references profiles (id)
);

create table fee_payments (
  id                  uuid primary key default gen_random_uuid(),
  student_id          uuid not null references profiles (id) on delete cascade,
  course_id           text not null references courses (id),
  amount_inr          integer not null check (amount_inr > 0),
  status              payment_status not null default 'created',
  gateway_order_id    text unique,           -- Razorpay order id
  gateway_payment_id  text unique,           -- Razorpay payment id
  created_at          timestamptz not null default now()
);

create table push_tokens (
  user_id   uuid not null references profiles (id) on delete cascade,
  token     text not null,
  platform  text not null check (platform in ('ios', 'android', 'web')),
  primary key (user_id, token)
);

-- ---------- Helpers ----------
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles p
    where p.id = auth.uid() and p.role in ('admissions', 'admin')
  );
$$;

-- Assign RPMC-YYYY-NNNN to new student profiles.
create or replace function public.assign_student_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.role = 'student' and new.student_id is null then
    new.student_id := 'RPMC-' || to_char(now(), 'YYYY') || '-'
      || lpad(nextval('student_number_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

create trigger profiles_assign_student_id
  before insert on profiles
  for each row execute function public.assign_student_id();

-- Create a profile when someone signs up. Name, mobile and course come from sign-up metadata.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, mobile, email, course_id)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', 'Student'),
    new.raw_user_meta_data ->> 'mobile',
    new.email,
    new.raw_user_meta_data ->> 'course_id'
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Stop students from changing their own role or student ID.
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.role <> old.role or new.student_id is distinct from old.student_id)
     and not public.is_staff() then
    raise exception 'Not allowed to change role or student ID';
  end if;
  return new;
end;
$$;

create trigger profiles_protect_fields
  before update on profiles
  for each row execute function public.protect_profile_fields();

-- ---------- Row-level security ----------
alter table courses enable row level security;
create policy "courses readable by signed-in users"
  on courses for select to authenticated
  using (active);

alter table profiles enable row level security;
create policy "read own profile or staff reads all"
  on profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());
create policy "update own profile"
  on profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

alter table referrals enable row level security;
create policy "referrer reads own, staff reads all"
  on referrals for select to authenticated
  using (referrer_id = auth.uid() or public.is_staff());
create policy "student creates own referral"
  on referrals for insert to authenticated
  with check (referrer_id = auth.uid());
create policy "staff updates referral status"
  on referrals for update to authenticated
  using (public.is_staff())
  with check (public.is_staff());

alter table notices enable row level security;
create policy "notices visible to matching audience"
  on notices for select to authenticated
  using (
    audience = 'all'
    or (audience = 'students' and exists (
          select 1 from profiles p where p.id = auth.uid() and p.role = 'student'))
    or (audience = 'staff' and public.is_staff())
    or public.is_staff()
  );
create policy "staff publishes notices"
  on notices for insert to authenticated
  with check (public.is_staff());

alter table fee_payments enable row level security;
create policy "student reads own payments, staff reads all"
  on fee_payments for select to authenticated
  using (student_id = auth.uid() or public.is_staff());
-- No insert/update policy: payments are created and confirmed only by the server
-- (Edge Function with the service role), after Razorpay signature verification.

alter table push_tokens enable row level security;
create policy "manage own push tokens"
  on push_tokens for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------- Notifications hook ----------
-- Add a Database Webhook on referrals (INSERT) that calls the 'notify-referral' Edge Function.
-- The function sends the admissions WhatsApp alert and an in-app push to staff.

-- ---------- Seed data ----------
insert into courses (id, code, name, fee_inr) values
  ('dmlt', 'DMLT', 'Diploma in Medical Laboratory Technology', 0),
  ('otat', 'OTAT', 'Operation Theatre & Anaesthesia Technology', 0),
  ('dmit', 'DMIT', 'Diploma in Medical Imaging Technology', 0),
  ('ddt',  'DDT',  'Diploma in Dialysis Technology', 0)
on conflict (id) do nothing;
