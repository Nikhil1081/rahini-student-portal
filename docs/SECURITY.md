# Security design and test results

Every protection below is covered by an automated test in
`backend/test/platform.test.mjs` (23 tests, all passing against PostgreSQL 16
and a real SMTP server), unless marked otherwise.

## Threats and protections

| Threat | Protection | Tested by |
|---|---|---|
| SQL injection | Every query is parameterised (`$1`, `$2`); sort columns come from a whitelist; search terms are escaped for `LIKE`. | Table 1 search and sort tests |
| Cross-site scripting | The app renders text with React Native (no HTML). Server pages escape every value and send a strict Content-Security-Policy with a per-request script nonce. Emails escape names. | Reset page CSP header test |
| Cross-site request forgery | The API uses `Authorization: Bearer` tokens, never cookies, so a third-party site cannot make an authenticated request. The reset form posts a single-use token. | Design |
| Unauthorised API access | Every protected route checks a signed, 15-minute access token, then reloads the user's role, status, email and session version from the database. | Privacy tests: 15 admin routes × student and anonymous |
| Privilege escalation | Admin = role `admin` **and** the configured admin email. Token claims are ignored. Other staff roles are removed at every start. | Forged-claim token, admin role on another email |
| Session hijacking | Access tokens expire after 15 minutes; refresh tokens are single-use, stored hashed, and reuse of an old one revokes the whole session family. Logout, password change and suspension end sessions. | Refresh rotation and theft test; suspension test |
| Brute-force login | 5 failures in 15 minutes lock that email for 15 minutes (unknown emails too); per-IP limits; Argon2id makes guessing slow. | Lockout test |
| Account enumeration | Login, forgot-password and lockout answers are identical for existing and unknown emails; forgot-password cooldown is silent. Registration says an email is taken (needed for sign-up), behind a rate limit. | Same-answer tests |
| Referral manipulation | One referral assignment per student (unique constraint), no self-referral (check constraint + email/phone match), codes must belong to an active student, duplicate leads blocked under an advisory lock. | Referral tests, 15-way concurrency test |
| Credential exposure | No secret in code or the app. Secrets only in server environment variables (`.env.example` has placeholders). Logs scrub tokens, emails and phone numbers. Error responses carry a request ID, never internals. API keys and refresh tokens are stored as hashes. | API key test checks the stored value is a 32-byte hash |
| Unauthorised student data access | Row-level security in PostgreSQL: a student context sees only its own rows; private tables (audit, logins, jobs, API keys, settings, metrics) are invisible to it. Students receive their own data only. | RLS test; "no other student data in any student response" test |

## Data protection

- **Passwords**: Argon2id (19 MiB, 2 passes, OWASP setting). Old bcrypt hashes are upgraded at next login.
- **Phone numbers and referral contacts**: AES-256-GCM, key from `DATA_ENCRYPTION_KEY`, key id stored with each value for rotation. Exact search uses an HMAC-SHA256 blind index (`BLIND_INDEX_KEY`).
- **Administrator two-factor secret**: AES-256-GCM.
- **Reset and verification links**: 256-bit random tokens, stored as SHA-256, single use, 15 minutes (reset) or 24 hours (verification).
- **Queued emails**: recipient and content are encrypted in the job table and deleted after sending.
- **Exports**: super administrator and college owner only, audit-logged (with role), CSV cells protected against formula injection, download links valid 2 minutes and once.
- **Transport**: HTTPS (Render TLS), HSTS in production.

## Administrator account

- Exactly one: `ADMIN_EMAIL`. It cannot be registered by anyone else.
- Two-factor sign-in (TOTP) required (`ADMIN_REQUIRE_MFA=true`): until it is set up, the admin can only reach the set-up screen. Codes cannot be replayed.
- Admin sessions last 1 day (students 30 days).
- Every admin action is in the audit log (Admin > Security).
- Break-glass: `ADMIN_PASSWORD_FORCE_RESET=true` or `ADMIN_MFA_RESET=true` for one restart, both audit-logged. No hidden accounts or back doors exist.

## Roles (SUPER_ADMIN, COLLEGE_OWNER, STUDENT)

| | Super administrator (`ADMIN_EMAIL`) | Rahini College owner (`OWNER_EMAIL`) | Student |
|---|---|---|---|
| Owner dashboard, both tables, contact details | ✓ | ✓ | – |
| Update admission status, follow-up dates, counselling remarks | ✓ | ✓ | – |
| Final referral report: edit, approve, finalize, reopen, print, export | ✓ | ✓ | – |
| Delete or suspend students, demo data, users and roles | ✓ | – | – |
| Settings, pause switch, API keys, health, audit log, sign-in history | ✓ | – | – |
| Own profile, referral link, own referral statistics | ✓ | ✓ | ✓ |

- Enforced three times: route middleware (`requireAdmin`, `requireStaff`), a
  separate database context per role, and row-level security policies. The
  owner context (`app.ctx = 'owner'`) can only **read** students and referrals of
  its own institution, **update** admission tracking and its own account, and
  work on reports. It cannot delete anything, read API keys, sessions, settings,
  jobs or the audit log (it can only add audit entries), or change its role:
  the database refuses these even if the API had a bug (tests cover each one).
- Roles are fixed by configuration. At every start-up any account other than
  `ADMIN_EMAIL` holding `admin`, or other than `OWNER_EMAIL` holding `owner`, is
  demoted. Nobody can promote an account from the app.
- Owner account: created at start-up with no usable password and a single-use
  invitation link (72 hours) to choose one. Optionally `OWNER_TEMP_PASSWORD`
  (environment only) allows one sign-in and forces a change first. Password
  resets never change the role. Two-factor sign-in is available
  (`OWNER_REQUIRE_MFA=true` makes it compulsory). Owner sessions last one day.
- The pause switch stops the owner as well as students; only the super
  administrator keeps access.

## Demonstration data

- 30 existing + 300 referred fictional students, `is_demo = true`, reserved
  domains (`@demo.example.com`, `@demo.example.org`), non-dialable `+91 0000x`
  numbers. They cannot sign in (no usable password; login, refresh and every
  request refuse `is_demo`), never receive email (refused when queued), and
  their referral codes are refused at registration and on the public page.
- Real figures exclude them by default; the app shows a DEMO MODE banner and
  every export containing them is watermarked “DEMO DATA — NOT FOR OFFICIAL USE”.
- Removal (super administrator, typed confirmation) deletes only rows that are
  both `is_demo` and on the demo domains, and is audit-logged.

## Service pause (contract control)

Admin > Settings > **Pause service for students** blocks every student action
(login, registration, password recovery, referral links, the app) and shows the
administrator's message. The administrator keeps full access, including exports,
and no data is changed or deleted. Pausing and resuming are recorded in the audit
log. `SERVICE_PAUSED=true` in the server environment does the same without
logging in. State this switch in the service agreement with the college.

## Handover

To hand the platform to a new owner: transfer the GitHub repository and the
Render workspace, change `ADMIN_EMAIL` to the new owner's address and set
`ADMIN_PASSWORD` + `ADMIN_PASSWORD_FORCE_RESET=true` for one deploy, rotate
`JWT_SECRET` (signs everyone out) and the SMTP credentials. Keep
`DATA_ENCRYPTION_KEY` and `BLIND_INDEX_KEY` unless you re-encrypt the data.

## Not covered by automated tests

- Penetration testing by a third party.
- TLS configuration (provided by Render).
- Android Keystore protection of the refresh token (provided by expo-secure-store).
