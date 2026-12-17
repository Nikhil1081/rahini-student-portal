# Load and stress tests (k6)

Run only against a **staging** database with **synthetic** data. The seeder
refuses database URLs that look like production.

```bash
# Needs k6 (https://k6.io), PostgreSQL client tools and Node 20+.
createdb rahini_stage
STAGING_DATABASE_URL=postgres://user:pass@localhost:5432/rahini_stage ./loadtest/run.sh
# Optional: LEVELS="50 100 250 500 1000" HOLD=90s SEED_USERS=5000 BURST=300
```

What `run.sh` does:

1. starts an isolated SMTP sink (`smtp-sink.mjs`): every email the platform sends is accepted and discarded, so no real email leaves the machine;
2. seeds 5,000 synthetic students (`@loadtest.invalid`), referral links between them and email-verification tokens (`seed.mjs`);
3. starts the API in production mode;
4. for each level (50, 100, 250, 500, 1,000 virtual users, then a 50-user recovery run): 30 s ramp-up, 90 s sustained load, 15 s ramp-down (`k6-script.js`), sampling API and PostgreSQL CPU and memory, database connections and the email queue every 2 s, then running the integrity checks (`integrity.sql`);
5. a registration burst: 300 students sign up at the same instant, half with one shared referral code, each retrying once with the same Idempotency-Key (`k6-burst.js`);
6. writes `results/SUMMARY.md`.

## Behaviour simulated

Each virtual student opens the app (course list), logs in as one of the 5,000
synthetic students or registers (15%, half with a referral code), then repeats
with 3–8 seconds of thinking between actions: profile and notices (45%),
referral lists (25%), submitting a referral (8%), opening a referral link and
checking a code (8%), confirming an email (5%), asking for a password reset (4%),
reloading courses (5%). Two administrators refresh the dashboard every 2 seconds:
analytics, Table 1 with search, sort and paging, Table 2 with filters, and System
Health.

## Notes on the measurements

- Per-IP rate limits are scaled up (`RATE_LIMIT_MULTIPLIER=1000`) because every
  virtual user comes from one machine; rate limiting is tested separately in the
  backend test suite.
- "Failed %" is k6's count of responses ≥ 400, which includes expected business
  answers (for example a duplicate referral, 409). The **5xx** column counts real
  server errors. "Critical" = login, registration, referral submission and
  password recovery.
- CPU is the share of one core used during each 2-second interval.
- Results are for the machine the test ran on (see `results/SUMMARY.md` and
  `../docs/HOSTING-AND-COSTS.md`), not for any particular hosting plan.
