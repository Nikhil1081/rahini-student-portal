# Hosting capacity and monthly costs

Prices checked on 17 December 2026 on render.com/pricing and render.com/docs/free,
converted at $1 = ₹94.85 (Wise mid-market rate that day). Prices change; check
before you buy. **Nothing here has been purchased or activated.**

## What was measured (not on Render)

The load tests ran on a 2-vCPU, 8 GB machine where the load generator (k6), the
API and PostgreSQL 16 shared the same 2 cores, with 5,000+ synthetic students.
Render could not be load-tested from here, so the plan sizes below are
**estimates** scaled from these measurements, not verified results.

| Concurrent users | Req/s | p95 (interactive) | p99 | Server errors | Login/registration p95 | API CPU (avg / peak, % of one core) | API memory |
|---|---|---|---|---|---|---|---|
| 250 | 73 | 13 ms | 31 ms | 0 | 52 ms | 18 / 48 | 218 MB |
| 500 | 141 | 19 ms | 52 ms | 0 | 74 ms | 36 / 113 | 256 MB |
| 1,000 | 275 | 335 ms | 687 ms | 0 | 1,380 ms | 62 / 188 | 332 MB |

Full table, method and the 300-student registration burst: `loadtest/results/SUMMARY.md`.
Each simulated user acts every 3–8 seconds, which is busier than a real student,
so real capacity per plan is likely higher than these figures suggest.

Database size with 5,597 accounts, 3,216 referral leads and all logs: **25 MB**.
10,000 students will need roughly 50–100 MB.

## The current free Render setup

| Limit | Free plan | Effect on this app |
|---|---|---|
| Sleep | Web service sleeps after 15 minutes without traffic; waking takes about a minute | The first student after a quiet period waits ~1 minute. The new app shows cached data meanwhile, but sign-in and registration must wait |
| Email | No outbound traffic on ports 25, 465 or 587 | Gmail SMTP cannot work. Use a provider on port 2525 (for example Brevo's free plan, 300 emails/day) or upgrade the web service |
| Database | 1 GB, expires 30 days after creation, then deleted after a 14-day grace period; no backups | Created 8 Dec 2026, so it expires around 7 Jan 2027. **Must be upgraded or moved before then** |
| Connections | 100 per free database | The API uses at most 20 (`DB_POOL_MAX`) |
| Bandwidth | 5 GB/month on the Hobby workspace, then $0.15/GB | Measured about 1.4 MB per hour of very active use; roughly 1 MB per student per month for typical use |
| Instance hours | 750 per workspace per month | One always-awake service uses ~730 |
| Background work | Runs inside the web service | Email retries and alerts pause while the service sleeps |
| CPU | Shared, small | Not measured here; not suitable for 500 concurrent users |

## Monthly cost by scenario (Render, Hobby workspace: $0 seat fee)

| Scenario | Web service | Database | Storage | Total (USD) | Total (₹) |
|---|---|---|---|---|---|
| 500 registered students (busiest moments ~25–50 online) | Starter, <1 CPU 512 MB, $7 | Basic 256 MB, $6 | 1 GB, $0.30 | $13.30 | **₹1,262** |
| 5,000 registered (~100–250 online at peaks) | Standard, 1 CPU 2 GB, $25 | 1 GB RAM, $19 | 2 GB, $0.60 | $44.60 | **₹4,230** |
| 500 concurrent users | Standard, 1 CPU 2 GB, $25 | 1 GB RAM, $19 | 2 GB, $0.60 | $44.60 | **₹4,230** |
| 10,000 registered (~500 online at admission peaks) | Standard, 1 CPU 2 GB, $25 | 1 GB RAM, $19 | 2 GB, $0.60 + ~5 GB bandwidth overage $0.75 | $45.35 | **₹4,301** |
| 1,000 concurrent users | 2 CPU 4 GB, $85 | 1 CPU 2 GB, $40 | 2 GB, $0.60 | $125.60 | **₹11,913** |

Cheapest workable setup today: keep the web service free and upgrade only the
database to Basic 256 MB ($6 + storage, about **₹600/month**), and send email
through a provider that accepts port 2525. Students then still see the
one-minute wake-up after quiet periods.

### Email

| Option | Limit | Cost | Works on free Render? |
|---|---|---|---|
| Your Gmail with an App Password | about 500 recipients/day | ₹0 | No (port 465/587 blocked); yes on Starter or above |
| Google Workspace account | about 2,000/day | not checked | Same as above |
| Brevo free (port 2525) | 300 emails/day | ₹0 | Yes |
| Brevo paid | from 5,000 emails/month | from $9 (about ₹854) | Yes |

Each registration sends 2–3 emails (confirmation, welcome, and one to the
referrer), so a 500/day limit covers about 150–200 registrations a day. The app
queues anything over `MAIL_DAILY_QUOTA` and sends it the next day.

**Self-hosted mail server**: not practical. Render blocks port 25 on every plan;
on a VPS it needs reverse DNS, SPF, DKIM, DMARC, IP warm-up and blocklist
monitoring, or reset emails go to spam.

## Bottlenecks, in the order you will meet them

1. **The free database expires** (early January 2027).
2. **Cold starts** on the free web service (~1 minute).
3. **Email on free Render** (blocked SMTP ports) and the daily email quota.
4. **Password hashing CPU** during registration rushes: Argon2id is deliberately
   slow. 300 simultaneous sign-ups took up to 7 seconds each on 2 cores; on a
   0.5-CPU plan expect several times longer. `HASH_CONCURRENCY` caps memory.
5. **One instance**: rate limits and the user cache are in memory. Before running
   two instances, move rate limits to Redis (Render Key Value); the database,
   job queue and API-key cache already work across instances.

## Portability

Everything is open source (Node.js, Express, PostgreSQL, Expo) with no
Render-specific code. The API runs anywhere Node 20+ and PostgreSQL 14+ run:
a VPS, Docker, AWS, Google Cloud or a college server.
