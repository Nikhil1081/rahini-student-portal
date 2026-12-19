# Owner role, demo data, date management and final referral report (19 December 2026)

✅ implemented and verified · 🟡 implemented, needs configuration or verification by you · ❌ incomplete or blocked

## Verified demo record counts (production, deploy dep-dcj1ismgekts738fegk0)

Server log: `Demonstration data: 30 existing + 300 referred students (330 created now).`
The same generator, run on test databases, passes these checks every time:
30 existing, 300 referred, exactly 10 per referrer, 330 total, no duplicate
names/phones/codes/emails, every referral dated after its referrer registered,
demo linked only to demo, all 300 start as Interested, nothing in the future,
no notification queued, and real records byte-for-byte unchanged. A second run creates 0.

## Checklist

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 1 | 30 existing demo students (ID, name, email, phone, course, academic year, code, link, dates, Active, 10 referrals) | ✅ | `src/demo.js`; test “demo data” |
| 2 | 300 referred demo students linked by real foreign keys, all fields, 9 admission statuses | ✅ | `referral_registrations` + `users.referred_by`; tests |
| 3 | Reusable, idempotent seed script; `is_demo`; no hardcoding in the app | ✅ | `scripts/seed-demo-data.mjs`, Admin > Demo data, `SEED_DEMO_REFERRALS` (once only) |
| 3 | Demo accounts: no sign-in, no email/SMS, codes refused | ✅ | test “demo accounts cannot sign in…” |
| 3 | Real / Demo / All switch, demo excluded from real figures by default, DEMO MODE banner | ✅ | every table, dashboard, report; browser test |
| 3 | Super-admin-only safe removal | ✅ | test “removing demo data…” |
| 4 | Table 1, 18 columns, drill-down to the 10 referred, copy code/link, individual report | ✅ | `Tables.js`, `/staff/existing-students/:id` |
| 5 | Table 2, 18 columns, status edits sync to Table 1, dashboard and report | ✅ | test “admission updates sync…” |
| 6 | Dates stored UTC, shown DD/MM/YYYY hh:mm AM/PM IST; 10 presets + custom; calendar; sort; date search; date-range export; clear; today default; follow-up reminders; overdue highlighting | ✅ | `src/dates.js`; test “date filters match the database in IST” |
| 7 | Roles SUPER_ADMIN / COLLEGE_OWNER / STUDENT in API **and** database policies | ✅ | test “access control” (API + RLS) |
| 8 | Owner account set up entirely in the app (no email): temporary password from the environment, forced change at first sign-in; super admin can issue a new one-time password in the app; reset keeps role; MFA available | ✅ | Created in production; test “owner password reset inside the app” |
| 9 | Owner dashboard: all cards and 7 charts from the database | ✅ | `/staff/dashboard`; browser test |
| 10 | Final referral report: header, summary, student-wise, detailed, inline edits, autosave, draft/review/approve/finalize, reopen with password, versions, restore, history, immutable snapshots, report-only vs record edits | ✅ | test “final referral report…” |
| 11 | PDF (cover, summary, charts, tables, sign-off, page numbers), Excel, CSV, print A4; watermark for demo | ✅ | test “exports”; checked visually |
| 12 | Search (name, email, phone, ID, code), filters, multiple at once, sort, server paging, rows per page, export filtered, reset | ✅ | tests + browser test |
| 13 | Audit: admin/owner logins, status changes, report edits/approvals/finalizations/downloads, record changes, demo generation/removal, with role | ✅ | test “audit trail” |
| 14 | Performance: indexed queries, server paging, no client-side bulk loads, lazy screens | ✅ | 330 demo records: seeding about 0.2 s; pages are 10–100 rows |
| 14 | 500 concurrent users with the new screens | 🟡 | Not re-measured. Earlier test covered the student/admin API only; 330 records loading fast proves nothing about 500 users |
| 15 | Automated tests | ✅ | 39/39 locally and in GitHub Actions |
| 15 | Android and desktop | ✅ / 🟡 | Android bundle builds and the web build passes 17 browser checks; please test the new APK on a real phone |

## Remaining configuration (only you can do these)

1. **Owner first sign-in**: give Balaji the temporary password privately. The app makes him choose his own password before anything else. No email is used. If he forgets it later: Users and roles > Reset password (one-time password).
2. **SMTP** (optional for the owner): only needed for student emails (verification, password reset links).
3. **Owner name**: `OWNER_NAME` is “Rahini College Owner”; he can change it in Profile.
4. **Demo data** is in production, flagged and excluded from real figures. Remove it from Admin > Demo data when you no longer need it.
5. Install APK v1.4 on every management phone; students do not need it unless you want them on the latest build.

## Deployment

Push to `main`: Render runs migration 003 automatically (additive; rollback in `ROLLBACK.md`).
New variables: `OWNER_EMAIL`, `OWNER_NAME`, `OWNER_TEMP_PASSWORD` (optional, one-time),
`OWNER_REQUIRE_MFA`, `OWNER_INVITE_HOURS`, `SEED_DEMO_REFERRALS`. See `.env.example`.

## Notes on definitions

- Table 1 lists the college's existing students. Everyone who came through a referral is tracked in Table 2, even after admission is confirmed.
- Interested = status Interested (not yet contacted). Contacted = any status after it. Counselling completed and applications count students who reached that stage or later. Conversion = confirmed ÷ referred.
- The college name shown is the configured “Rahini Paramedical College”.

## Simplified app (19 December 2026, at the college's request)

- The app no longer shows the Real / Demo / All switch: it always shows all records. The data-scope logic stays on the server (`data=` parameter), and exports containing demo records are still watermarked.
- Date filters offer only a custom range.
- Dashboard: summary cards, daily referral trend and course-wise interest only.
- Table 1 and Table 2 screens are removed from the app; the data stays in the database.
- FINAL REFERRAL REPORT = Lead Generation Report (Table 3): Names (one referrer or ALL), start date, end date, download Excel or CSV. Columns: SL NO, LEAD NAME, EMAIL ID, MOBILE NO, COURSE INTERESTED, REMARKS.
- The earlier report workflow (draft, approval, versions) and table endpoints remain on the server but have no screens.
