-- 006: "Refer a friend" leads join the Lead Generation Report: they get the same
-- status and owner remarks as registered referrals, and the owner may update them.
alter table referrals add column if not exists lead_status text not null default 'interested';
alter table referrals drop constraint if exists referrals_lead_status_check;
alter table referrals add constraint referrals_lead_status_check
  check (lead_status in ('interested', 'not_interested', 'registered', 'not_registered'));
alter table referrals add column if not exists owner_remarks text;
create index if not exists referrals_referrer_created_idx on referrals (referrer_id, created_at);

drop policy if exists referrals_owner_update on referrals;
create policy referrals_owner_update on referrals for update
  using (app_ctx() = 'owner' and institution_id = app_inst())
  with check (app_ctx() = 'owner' and institution_id = app_inst());
