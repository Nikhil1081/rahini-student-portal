// Reusable demo data generator. Idempotent: running it again creates nothing new.
//   node scripts/seed-demo-data.mjs            create what is missing, print counts and checks
//   node scripts/seed-demo-data.mjs --status   counts and checks only
//   node scripts/seed-demo-data.mjs --remove   delete demonstration records only
// Uses DATABASE_URL, DATA_ENCRYPTION_KEY and BLIND_INDEX_KEY from the environment
// (the same values as the API, so phone numbers stay readable).
const { validateConfig } = await import('../src/config.js');
const problems = validateConfig().filter((p) => !/ADMIN_PASSWORD|OWNER_/.test(p));
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
const { migrate, system, pool } = await import('../src/db.js');
const { seedDemoData, demoStatus, removeDemoData } = await import('../src/demo.js');
await migrate();
const arg = process.argv[2];
let out;
if (arg === '--status') out = await system((q) => demoStatus(q));
else if (arg === '--remove') out = await removeDemoData({ actor: 'system' });
else out = await seedDemoData({ actor: 'system' });
console.log(JSON.stringify(out, null, 2));
await pool.end();
