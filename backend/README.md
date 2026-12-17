# Rahini Student Portal API

The college's own backend: Node.js 22, Express 4 and PostgreSQL 16. Students
use only their normal login; no student ever needs an API key, a developer
account or any configuration. All service credentials live in this server's
environment, never in the app.

- Install, test and deploy: [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md)
- Security design and test results: [../docs/SECURITY.md](../docs/SECURITY.md)
- Migrations and rollback: [../docs/ROLLBACK.md](../docs/ROLLBACK.md)
- Hosting capacity and costs: [../docs/HOSTING-AND-COSTS.md](../docs/HOSTING-AND-COSTS.md)
- Load tests: [../loadtest/README.md](../loadtest/README.md)
- Every setting: [.env.example](.env.example)

## What it does

| Area | Details |
|---|---|
| Accounts | Registration (transaction-safe, idempotent), login, Argon2id passwords, 15-minute access tokens + rotating refresh tokens, lockout, new-device emails |
| Email | Verification, welcome, password reset (single-use 15-minute link, 60 s cooldown), password changed, referral registered/approved/rejected, suspicious sign-in, admin digest and alerts. Queued in PostgreSQL, retried with backoff, sent only through the owner's SMTP |
| Referrals | Unique code and link per student; Table 1 (students/referrers with counts) and Table 2 (students who joined through a referral) with server-side search, sort, filter, pagination; approve/reject; CSV, Excel, PDF exports; leads from "Refer a friend" |
| Administrator | One account (`ADMIN_EMAIL`), two-factor sign-in, analytics, System Health, alerts, audit log, sign-in history, settings, application API keys |
| Protection | Row-level security, AES-256-GCM for phone numbers and contacts, per-user and per-IP limits, priority load shedding, idempotency keys, compression, security headers |

## API overview

Student: `POST /api/auth/register | login | refresh | logout | forgot | reset-password | mfa`,
`POST /api/auth/verify-email/resend`, `GET|PATCH /api/me`, `POST /api/me/password`,
`GET /api/me/referrals`, `GET|POST /api/referrals`, `GET /api/notices`,
`GET /api/courses`, `GET /api/referral-codes/:code`, `GET /api/payments`.

Administrator (`/api/admin`, admin + two-factor only): `students`, `students/:id`,
`students/:id/reset-link`, `referral-registrations` (+ `/:id/approve|reject`),
`leads`, `stats`, `health`, `audit`, `logins`, `jobs`, `settings`, `email/status`,
`email/test`, `api-keys` (+ rotate, revoke, revoke-all, usage), `mfa/*`,
`export/:table.:format`, `export-link`.

Integrations (`/api/v1/service`, application API key with scopes): `stats`,
`students` (masked), `referral-registrations`, `leads`.

Pages: `/verify-email`, `/reset-password`, `/r/:code`. Health: `/api/health`, `/api/health/ready`.

## Files

```
migrations/001_base.sql, 002_production.sql   schema (run automatically, once each)
src/server.js        start-up: config check, migrations, backfill, admin, worker
src/app.js           middleware, routing, error handling
src/config.js        environment variables and validation
src/db.js            pool, row-level-security contexts, migration runner
src/backfill.js      encrypts existing data, assigns referral codes
src/crypto.js        AES-256-GCM, blind indexes, tokens, referral codes
src/passwords.js     Argon2id with a concurrency cap
src/sessions.js      access/refresh tokens
src/totp.js          two-factor codes
src/authz.js         requireAuth / requireAdmin
src/limits.js        rate limits, load shedding, idempotency
src/jobs.js          job queue and worker
src/mailer.js        SMTP and email templates
src/monitor.js       metrics storage, alerts, cleanup, digest, health report
src/metrics.js       request timing, active users
src/apiKeys.js       application API keys
src/exporters.js     CSV, Excel, PDF
src/routes/          auth, student, admin, service, pages
scripts/decrypt-mobiles.mjs   rollback helper
test/platform.test.mjs        integration and security tests
```
