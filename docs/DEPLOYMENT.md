# Installation and deployment

## Local installation (Windows, macOS or Linux)

Needs Node.js 20+ (22 recommended), Docker Desktop (for PostgreSQL) and Git.

```bash
git clone https://github.com/Nikhil1081/rahini-student-portal.git
cd rahini-student-portal

# 1. Database
docker run --name rahini-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=rahini -p 5432:5432 -d postgres:16

# 2. API
cd backend
npm install
cp .env.example .env        # then edit .env (see below)
npm start                   # migrates the database, then listens on PORT
```

Minimum `.env` for local use (generate your own values):

```
NODE_ENV=development
DATABASE_URL=postgres://postgres:postgres@localhost:5432/rahini
JWT_SECRET=<openssl rand -hex 32>
DATA_ENCRYPTION_KEY=<openssl rand -base64 32>
BLIND_INDEX_KEY=<openssl rand -base64 32>
ADMIN_PASSWORD=<a long password>
API_PUBLIC_URL=http://localhost:4000
```

`npm start` reads environment variables, not the `.env` file. Load it with
`node --env-file=.env src/server.js` (Node 20.6+), or set the variables in your shell.
On Windows PowerShell without OpenSSL, generate keys with
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.

```bash
# 3. App (second terminal)
cd mobile
npm install
EXPO_PUBLIC_API_URL=http://localhost:4000/api npx expo start --web    # browser
EXPO_PUBLIC_API_URL=http://<your-PC-IP>:4000/api npx expo start       # phone with Expo Go, same Wi-Fi
```

### Tests

```bash
cd backend
# An EMPTY test database: the tests wipe it.
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/rahini_test npm test
```

23 integration tests run against real PostgreSQL and a local SMTP server:
registration, concurrency, referrals, sessions, lockout, password recovery,
two-factor, both admin tables, exports, privacy, row-level security, API keys,
suspension, health, email retries and rate limits.

## Production on Render (current host)

The service `rahini-api` deploys from GitHub `main`. Build command
`cd backend && npm install`, start command `cd backend && npm start`.

### Environment variables to set (Render > rahini-api > Environment)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the database's **Internal** URL |
| `JWT_SECRET` | already set |
| `DATA_ENCRYPTION_KEY` | `openssl rand -base64 32`; **copy into your password manager** |
| `BLIND_INDEX_KEY` | `openssl rand -base64 32` (different from the above) |
| `API_PUBLIC_URL` | `https://rahini-api.onrender.com` |
| `ADMIN_EMAIL` | `nikhilofficial1324@gmail.com` (already set) |
| `ADMIN_REQUIRE_MFA` | `true` |
| `DB_STORAGE_LIMIT_MB` | `1024` on the free database |
| `SMTP_*`, `MAIL_FROM` | from your own email account (next section) |
| `APP_DOWNLOAD_URL` | where students download the app (optional) |
| `SEED_DEMO` | `false` for real use |

Remove `DEMO_SHOW_RESET_CODE` (no longer used).

### Email: what works on which plan

Render's free web services cannot open outbound connections on ports 25, 465
or 587. So:

- **Free plan**: use a provider that accepts SMTP on port **2525**, for example a
  free Brevo account (300 emails a day): `SMTP_HOST=smtp-relay.brevo.com`,
  `SMTP_PORT=2525`, `SMTP_SECURE=false`, `SMTP_USER`/`SMTP_PASS` = the SMTP key
  from your Brevo account, `MAIL_FROM` = a sender address you verified in Brevo,
  `MAIL_DAILY_QUOTA=280`.
- **Paid instance (Starter or above)**: Gmail works with an App Password:
  `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`,
  `SMTP_USER=<your Gmail>`, `SMTP_PASS=<16-character App Password>`,
  `MAIL_FROM="Rahini Paramedical College <your Gmail>"`, `MAIL_DAILY_QUOTA=450`
  (personal Gmail allows about 500 a day; Google Workspace about 2,000).

After setting them: Admin > Settings > **Send me a test email**. The Health page
shows sent and failed emails and the daily quota.

**Self-hosted SMTP** was evaluated and is not practical here: Render blocks
port 25 on every plan, and a self-run mail server on a VPS needs a clean IP
reputation, reverse DNS, SPF, DKIM and DMARC, and ongoing blocklist monitoring;
without those, password-reset emails land in spam.

### Deploy steps

1. **Back up the database** (see [ROLLBACK.md](ROLLBACK.md)).
2. Set the environment variables above. Save without deploying.
3. Deploy the latest commit (Render > Manual Deploy). The log shows
   `Applied migration 002_production.sql` and `Backfill updated N rows`.
4. Log in to the app as the administrator: it asks you to set up two-factor
   sign-in with an authenticator app. Do it, then open Admin > Health.
5. Admin > Settings > Send me a test email.

### The free database expires

The free Render database was created on 2026-12-08 and expires 30 days after
creation, then is deleted after a 14-day grace period. **Before that date**,
upgrade it in the Render dashboard (Basic-256mb is $6/month) or move to another
PostgreSQL. Free databases have no backups.

## Android app

GitHub Actions builds an APK on every push to `mobile/` and attaches it to a
GitHub release. The API address is set in `.github/workflows/android-apk.yml`
(`EXPO_PUBLIC_API_URL`). For the Play Store, create an upload key and sign an
app bundle (`eas build -p android --profile production`).

## Moving to another PostgreSQL database (for example Neon)

Set `NEW_DATABASE_URL` on the server and deploy; leave `DATABASE_URL` as it is. At
start-up the server creates the tables in the new database, blocks writes on the
old one, copies every table, compares a checksum of each table on both sides and
then runs on the new database (`src/moveDatabase.js`). The log ends with
"Database move complete". If anything fails the deploy fails, the running version
stays on the old database, and the next deploy copies again. Keep
`NEW_DATABASE_URL` set afterwards: it is the database in use from then on.

## Two apps: students and management

| | Students | Management (super admin, college owner) |
|---|---|---|
| Website | `/` | `/manage` |
| Android | `Rahini-Student-Portal.apk` (`com.rahiniedu.student`) | `Rahini-Admin.apk` (`com.rahiniedu.admin`) |
| Windows | `Rahini-Student-Portal-setup.exe` / `-portable.exe` | `Rahini-Admin-setup.exe` / `-portable.exe` |

One codebase: `APP_VARIANT` and `EXPO_PUBLIC_APP_VARIANT` (`student` or `admin`) select
the phone app (`mobile/app.config.js`, `mobile/src/variant.js`), `APP_VARIANT` the Windows
app (`desktop/electron-builder.config.js`). The student APK does not contain the
management screens. This is a separation of screens; access itself is decided by the
server for every request. Both workflows upload to the GitHub release `downloads`,
replacing the previous files, so the links stay the same.
