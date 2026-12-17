# Rahini Student API

Backend for the Rahini Student Portal: student sign-up and login, password reset, profile, courses,
notices, referral leads (with WhatsApp handoff to admissions), administrator-only student and referral records, and fee payments
through Razorpay.

Stack: Node.js 20+, Express, Postgres 13+, JWT sessions, bcrypt password hashing.

## Run locally

```bash
cd backend
npm install
export DATABASE_URL="postgresql://USER:PASS@localhost:5432/rahini"
export JWT_SECRET="$(openssl rand -hex 32)"
export SEED_DEMO=true            # creates demo accounts (see below)
export DEMO_SHOW_RESET_CODE=true # returns reset codes in the API response (demo only)
npm start
```

Run the end-to-end checks against a running server:

```bash
API_URL=http://localhost:4000/api npm test
```

## Demo account (SEED_DEMO=true)

`student.demo@rahini.test` / `Demo@1234` (student, DMLT). There are no demo staff or admin accounts.

Turn off `SEED_DEMO` and `DEMO_SHOW_RESET_CODE` before launch.

## Administrator access

Only one account can see the student and referral tables, contact details, analytics and exports:
`ADMIN_EMAIL` (default `nikhilofficial1324@gmail.com`). It is created or updated at startup from
`ADMIN_PASSWORD`, which lives only in the server environment.

- Nobody can register that email, and the app's forgot/reset flow never works for it. To change the
  admin password, change `ADMIN_PASSWORD` and redeploy (this also signs the admin out everywhere).
- At startup every other account with a staff or admin role is turned back into a student.
- Every request is checked against the database: role `admin` **and** the admin email. Tokens carry no role.
- Admin endpoints: `GET /api/admin/students`, `GET /api/admin/referrals`, `PATCH /api/admin/referrals/:id`,
  `GET /api/admin/stats`, `GET /api/admin/export/students.csv`, `GET /api/admin/export/referrals.csv`,
  and `POST /api/notices`. Students get `403`, anonymous callers `401`.
- Students only ever receive their own profile, payments and referrals (friend name, course, status;
  no contact details).
- Database: row-level security on `users`, `referrals` and `payments`. Each request runs in a
  transaction tagged with the caller's context, so a student context can only read or write its own
  rows even if a query is wrong. If the database login is a superuser, requests switch to the
  restricted role `rahini_rls` so the policies still apply.
- When a referred friend registers (matching mobile or email, or the referrer's student ID as a
  referral code), the referral is marked `registered` and linked to the new student, and the new
  student records who referred them. The admin screen refreshes every 15 seconds.

Test it: `node test/privacy.mjs` (67 checks; see the header of the file for the variables it needs).

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `JWT_SECRET` | yes | Signs session tokens. Keep it secret. |
| `ADMIN_EMAIL` | no | The only administrator (default `nikhilofficial1324@gmail.com`) |
| `ADMIN_PASSWORD` | yes, for admin access | Administrator password, at least 12 characters |
| `DATABASE_SSL` | Render | `true` for Render's external connections |
| `PORT` | no | Defaults to 4000 (Render sets this) |
| `ADMIN_WHATSAPP` | no | Admissions number for referral alerts, digits with country code |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | no | WhatsApp Business Cloud API for automatic alerts |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | no | Fee payments. Without them, payment endpoints return 503. |
| `DEMO_SHOW_RESET_CODE` | no | `true` returns the reset code in the response (demo only) |
| `SEED_DEMO` | no | `true` creates the demo accounts on start |
| `CORS_ORIGIN` | no | Comma-separated allowed origins. Defaults to all. |

## API overview

All routes are under `/api`. Send `Authorization: Bearer <token>` for protected routes.

- `POST /auth/register`, `POST /auth/login`, `POST /auth/forgot`, `POST /auth/reset`
- `GET /me`, `PATCH /me`
- `GET /courses`
- `GET /notices`, `POST /notices` (staff)
- `POST /referrals`, `GET /referrals` (`?scope=all` for staff), `PATCH /referrals/:id` (staff)
- `GET /payments`, `POST /payments/order`, `POST /payments/verify`
- `GET /admin/stats` (staff)

## Notes before launch

- **Password reset email/SMS:** `POST /auth/forgot` creates a code but does not send it yet. Add an
  email or SMS provider where the comment in `routes.js` says so.
- **WhatsApp Cloud API:** outside the 24-hour customer-service window, Meta only allows approved
  message templates. The automatic alert sends free text, so it works only inside that window.
  Create an approved template for production alerts.
- **Staff roles** are read from the signed token. A role change takes effect at the next login.
- **Demo accounts and reset codes** must be turned off for launch.
