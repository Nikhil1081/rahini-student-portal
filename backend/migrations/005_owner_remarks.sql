-- 005: owner's own remarks on each lead (Lead Generation Report). Additive only.
alter table referral_registrations add column if not exists owner_remarks text;
