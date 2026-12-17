# Production upgrade: completion report (17 December 2026)

✅ implemented and verified · 🟡 implemented, needs configuration or testing · ❌ incomplete or blocked

## Checklist

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Application-owned backend REST API; no third-party or student API keys | ✅ | `backend/src/routes/*`; the app holds no service credentials |
| 2 | Centralised credentials in server environment only; `.env.example` with placeholders | ✅ | `backend/.env.example`; startup refuses to run without required secrets |
| 3 | Application API keys: generation, prefix + hash storage, show once, scopes, expiry, rotation, revocation, emergency revoke-all, usage stats, rate limits, suspicious-use flag, last used, masked display | ✅ | API keys test; Admin > API keys |
| 4 | Individual sessions: 15-min access tokens, rotating refresh tokens, theft detection, expiry, automatic renewal | ✅ | Sessions test |
| 5 | Role-based and per-user authorisation; per-user and per-IP limits; fair use; load shedding | ✅ | Privacy and rate-limit tests; load test |
| 6 | Exclusive administrator (`nikhilofficial1324@gmail.com`) enforced in the API and in PostgreSQL row-level security | ✅ | Privacy and RLS tests |
| 7 | Administrator two-factor sign-in | ✅ | 2FA test; browser test |
| 8 | Table 1 (students/referrers) and Table 2 (referral registrations), synchronised, live counts, drill-down, approve/reject | ✅ | Table tests; browser test |
| 9 | Duplicate-registration, self-referral and duplicate-assignment prevention, safe under concurrency | ✅ | 10-way and 15-way concurrency tests; 300-student burst |
| 10 | Server-side search, sort, filter, pagination | ✅ | Table 1 test |
| 11 | CSV, Excel and PDF exports | ✅ | Export test |
| 12 | Existing records preserved through migration | ✅ | Upgrade test on an old database; live deploy encrypted 5 rows, deleted none |
| 13 | Password recovery: email link, single use, 15 min, 60 s cooldown, strength meter, show/hide, expired-link page, confirmation email, sessions ended | ✅ code / 🟡 delivery | Recovery test with a real SMTP server. **Live delivery needs your SMTP settings** |
| 14 | Notification emails (registration, verification, referral registered/approved/rejected, reset, password changed, suspicious sign-in, admin digest, alerts) | ✅ code / 🟡 delivery | Same |
| 15 | Email queue: asynchronous, priority, retries with backoff, quota, failure monitoring, never simulated | ✅ | Email retry test; Health page |
| 16 | AES-256-GCM for phone numbers, referral contacts, 2FA secrets; Argon2id passwords | ✅ | Registration and leads tests check the stored values |
| 17 | Protection against SQL injection, XSS, CSRF, hijacking, brute force, enumeration, referral manipulation, privilege escalation | ✅ | `docs/SECURITY.md` |
| 18 | Audit log, sign-in history | ✅ | Admin > Security |
| 19 | System Health page with real metrics and alerts | ✅ | Health tests; bug found and fixed during load testing (per-minute history was not stored) |
| 20 | Indexes, pooling, transactions, idempotency keys, timeouts, compression, health endpoints | ✅ | Load test, burst test |
| 21 | Load tests at 50, 100, 250, 500 and 1,000 users, recovery, burst, integrity after each | ✅ on a 2-vCPU test machine / 🟡 on Render | `loadtest/results/SUMMARY.md`. Render itself was not load-tested |
| 22 | 500 concurrent users | ✅ on the test machine (p95 19 ms, 0 errors) / 🟡 on Render | Needs a paid instance; see costs |
| 23 | Android start-up: instant start from cached session, no waiting on a sleeping server, bundled course list, skeletons, lazy tabs, deferred admin code, inline WebP logo, fewer requests, 20 s timeouts with retry | ✅ built / 🟡 not measured on a phone | No Android device or emulator was available here |
| 24 | Web build: Lighthouse mobile 90–94 (median 93), LCP 2.2–2.4 s, CLS 0.01 | ✅ on a local compressed host | Not yet hosted publicly |
| 25 | Cold starts on Render free plan | ❌ blocked on plan | Only a paid instance removes the 1-minute wake-up |
| 26 | Database backups | 🟡 | Free Render database has none; procedure in `docs/ROLLBACK.md`; paid plan adds daily backups |
| 27 | Free database expiry (about 7 January 2027) | ❌ needs your action | Upgrade or move the database before then |
| 28 | Multi-institution readiness (institutions table, institution ids, feature flag off) | 🟡 scaffolding only | Disabled; no per-institution admins or billing yet |
| 29 | Hosting assessment and INR costs | ✅ | `docs/HOSTING-AND-COSTS.md` |
| 30 | Migrations, rollback, local install, production deploy, README | ✅ | `docs/` |
| 31 | CI: backend tests on every push; APK on every app change | ✅ | GitHub Actions, both green |

## Remaining external configuration (only you can do these)

1. **Back up the two new keys**: Render > rahini-api > Environment: copy `DATA_ENCRYPTION_KEY` and `BLIND_INDEX_KEY` into a password manager. Without them, phone numbers cannot be read.
2. **Email**: on the free plan, a provider on port 2525 (for example your own Brevo account); on a paid plan, your Gmail App Password. Then Admin > Settings > Send me a test email.
3. **Database**: upgrade the free Render database before it expires, then take a first backup.
4. **Optional**: Starter instance ($7/month) to remove cold starts and allow Gmail SMTP.
5. **Install app v1.1** on every phone: older versions cannot sign in to the upgraded server.
6. **First admin sign-in**: set up two-factor with an authenticator app when asked.

## Bugs found and fixed during testing

- Rotating an API key with a 0-hour grace period kept the old key working for 24 hours.
- A student's "my referrals" list failed to load.
- Per-minute monitoring history was never stored, so 30-day totals and alerts had no data.
- An immediate retry after a successful registration could get "already processing" instead of the saved result.
- Per-IP registration limit (30 per 10 minutes) would have blocked students registering together on campus Wi-Fi; raised to 300.
- Start-up exited when the free database was slow to accept connections; it now waits and retries.
