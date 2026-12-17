# Rahini Student Portal

Student registration, referrals and administration for Rahini Paramedical
College: an Android app (Expo / React Native, also runs in a browser), the
college's own API (Node.js + PostgreSQL), and an administrator console inside the
app for one owner account.

| Folder | What it is |
|---|---|
| `backend/` | API, database migrations, email queue, tests. See [backend/README.md](backend/README.md) |
| `mobile/` | Android app (and web build). Students and the administrator use the same app |
| `loadtest/` | k6 load and stress tests, synthetic data seeder, results |
| `docs/` | [Completion report](docs/COMPLETION-REPORT.md), [deployment](docs/DEPLOYMENT.md), [security](docs/SECURITY.md), [rollback](docs/ROLLBACK.md), [hosting and costs](docs/HOSTING-AND-COSTS.md) |
| `.github/workflows/` | Builds the Android APK and runs the backend tests on every push |
| `index.html` | The first browser prototype (data kept in the browser only). Superseded by the app; not for real student data |

Students need only their email and password. The college owns every
credential (database, email account, signing keys) and keeps them in the
server's environment variables; see [backend/.env.example](backend/.env.example).
