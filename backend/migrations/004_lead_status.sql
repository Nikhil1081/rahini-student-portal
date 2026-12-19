-- 004: lead status for the Lead Generation Report (Final referral report).
-- One of: interested, not_interested, registered, not_registered. Additive only.
alter table referral_registrations add column if not exists lead_status text not null default 'interested';
alter table referral_registrations drop constraint if exists referral_registrations_lead_status_check;
alter table referral_registrations add constraint referral_registrations_lead_status_check
  check (lead_status in ('interested', 'not_interested', 'registered', 'not_registered'));
create index if not exists rr_lead_status_idx on referral_registrations (lead_status);
