# Migrations and rollback

## How migrations run

`backend/migrations/NNN_*.sql` run in order at server start, each once, inside a
transaction, under a PostgreSQL advisory lock (so two instances never migrate at
the same time). Applied files are recorded in `schema_migrations`. A failing
migration rolls back completely and the server does not start.

| File | What it does | Destructive? |
|---|---|---|
| `001_base.sql` | Original schema (users, referrals, notices, payments, courses, row-level security). Idempotent. | No |
| `002_production.sql` | Adds columns and tables: encrypted phone numbers, referral codes, referral registrations (Table 2), sessions, email tokens, login history, job queue, audit log, metrics, alerts, settings, API keys, institutions. Copies old `referred_by` links into `referral_registrations`. | No: nothing is dropped |

After the SQL, `backend/src/backfill.js` (needs `DATA_ENCRYPTION_KEY`):
1. encrypts every phone number into `users.mobile_enc` + `mobile_bidx`, then clears the readable `users.mobile`;
2. encrypts referral-lead contacts the same way;
3. gives every student a referral code.

Step 1 and 2 replace readable values with encrypted ones. **Before the first
deploy, take a database backup** (below) so the readable values can be restored
if the encryption key is ever lost.

## Back up before deploying

```bash
# Render: Dashboard > rahini-db > Connect > "External Database URL" (temporarily allow your IP in Networking)
pg_dump --format=custom --no-owner --file=rahini-$(date +%F).dump "$EXTERNAL_DATABASE_URL"
```

Paid Render Postgres plans also keep daily backups with point-in-time recovery.
The free plan has no automatic backups.

## Roll back the application

Render: Dashboard > rahini-api > Events > pick the previous successful deploy >
**Rollback**. The old code ignores the new tables and columns.

The previous release (commit `71e2c2b`) reads `users.mobile`, which the backfill
cleared. To roll the code back fully, first restore readable numbers:

```sql
-- Run with the server stopped, using a one-off Node script, because decryption
-- needs DATA_ENCRYPTION_KEY. See scripts/decrypt-mobiles.mjs.
```

```bash
cd backend && DATABASE_URL=... DATA_ENCRYPTION_KEY=... BLIND_INDEX_KEY=... JWT_SECRET=... node scripts/decrypt-mobiles.mjs
```

## Migration 003 (roles, demo data, reports)

003 only adds columns, tables, policies and triggers; older code ignores them.
To remove the demonstration records only, use Admin > Demo data > Remove, or
`node scripts/seed-demo-data.mjs --remove`. To remove 003 completely (deletes all
final referral reports and their versions, and admission tracking fields):

```sql
begin;
select set_config('app.ctx', 'system', true);
delete from users where is_demo;
drop table if exists referral_report_history, referral_report_versions, referral_reports cascade;
drop sequence if exists report_number_seq;
drop trigger if exists rr_touch on referral_registrations;
drop trigger if exists users_touch on users;
drop policy if exists users_owner_read on users; drop policy if exists users_owner_self on users;
drop policy if exists rr_owner_read on referral_registrations; drop policy if exists rr_owner_update on referral_registrations;
drop policy if exists referrals_owner_read on referrals; drop policy if exists audit_owner_insert on audit_log;
alter table referral_registrations drop column if exists is_demo, drop column if exists admission_status,
  drop column if exists interested_course_id, drop column if exists preferred_department, drop column if exists enquiry_at,
  drop column if exists follow_up_date, drop column if exists admission_confirmed_at, drop column if exists counsellor_remarks,
  drop column if exists updated_at, drop column if exists updated_by;
update users set role = 'student' where role = 'owner';
alter table users drop column if exists is_demo, drop column if exists academic_year, drop column if exists updated_at,
  drop column if exists must_change_password;
delete from schema_migrations where name = '003_roles_demo_reports.sql';
commit;
```

## Roll back the database schema (only if really needed)

002 only adds things, so leaving it in place is safe for older code. To remove
it completely (this deletes sessions, audit logs, metrics, API keys and the
referral-registration table):

```sql
begin;
drop table if exists api_key_daily, api_keys, app_settings, alerts, error_log, metrics_minute, audit_log,
  idempotency_keys, email_log, jobs, login_throttle, login_events, email_tokens, auth_sessions, referral_registrations cascade;
alter table users drop column if exists mobile_enc, drop column if exists mobile_bidx, drop column if exists referral_code,
  drop column if exists email_verified_at, drop column if exists last_login_at, drop column if exists failed_logins,
  drop column if exists locked_until, drop column if exists password_changed_at, drop column if exists mfa_secret_enc,
  drop column if exists mfa_pending_secret_enc, drop column if exists mfa_enabled_at, drop column if exists mfa_last_step,
  drop column if exists reset_requested_at, drop column if exists verify_requested_at, drop column if exists status,
  drop column if exists institution_id;
alter table referrals drop column if exists friend_mobile_enc, drop column if exists friend_mobile_bidx,
  drop column if exists friend_email_enc, drop column if exists friend_email_bidx, drop column if exists institution_id;
drop table if exists institutions;
delete from schema_migrations where name = '002_production.sql';
commit;
```

Run `scripts/decrypt-mobiles.mjs` **before** this, or phone numbers are lost.

## Restore from a backup

```bash
pg_restore --clean --if-exists --no-owner --dbname="$EXTERNAL_DATABASE_URL" rahini-YYYY-MM-DD.dump
```
