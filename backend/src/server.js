import { config, validateConfig } from './config.js';

const problems = validateConfig();
if (problems.length) {
  console.error('The server cannot start until these settings are fixed:\n- ' + problems.join('\n- '));
  process.exit(1);
}

const { useNewDatabase, copyOldDatabase, finishMove } = await import('./moveDatabase.js');
const move = useNewDatabase(); // before db.js opens its connections

const { migrate, pool } = await import('./db.js');
const { runBackfills } = await import('./backfill.js');
const { bootstrapAdmin, bootstrapOwner } = await import('./admin.js');
const { seedDemoData, removeDemoData, DEMO_VERSION } = await import('./demo.js');
const { seedDemo } = await import('./seed.js');
const { createApp } = await import('./app.js');
const { startWorker, stopWorker } = await import('./jobs.js');
const { startMonitor } = await import('./monitor.js');
const { listenForKeyChanges } = await import('./apiKeys.js');
const { verifySmtp } = await import('./mailer.js');

await migrate();
const moved = move ? await copyOldDatabase(move) : null;
if (moved) console.log(`Database copied and verified: ${moved.rows} rows in ${moved.tables} tables.`);
else if (move) console.log('Running on the new database (move completed earlier).');
await runBackfills();
await bootstrapAdmin();
await bootstrapOwner().catch((err) => console.error('College owner set-up failed:', err.message));
if (config.seedDemo) await seedDemo();
if (config.seedDemoReferrals) {
  // Once only: if the administrator later removes the demo data, a restart does not bring it back.
  const { system } = await import('./db.js');
  const st = (await system((q) => q(`select (select value from app_settings where key = 'demo_data_last_seeded') as seeded,
      (select value from app_settings where key = 'demo_data_version') as version,
      (select count(*)::int from users where is_demo) as demo`))).rows[0];
  if (!st.seeded) {
    const r = await seedDemoData({ actor: 'system' });
    console.log('Demonstration data: %d existing + %d referred students (%d created now).', r.existing, r.referred, r.created);
  } else if (st.demo > 0 && Number(st.version || 1) < DEMO_VERSION) {
    // Newer generator (better dates): replace the old demo records once. Real records are never touched.
    const gone = await removeDemoData({ actor: 'system' });
    const r = await seedDemoData({ actor: 'system' });
    console.log('Demonstration data upgraded to version %d: removed %d, created %d.', DEMO_VERSION, gone.removedUsers, r.created);
  }
}
await listenForKeyChanges().catch((err) => console.error('API key change listener not started:', err.message));

const smtp = await verifySmtp();
console.log(smtp.ok ? 'SMTP login verified.' : `Email delivery is not active: ${smtp.reason}. Emails stay queued until SMTP works.`);

if (config.workerEnabled) {
  await startWorker();
  startMonitor();
}

if (moved) {
  await finishMove((await import('./db.js')).system);
  console.log('Database move complete. The old database is no longer used.');
}
const server = createApp().listen(config.port, () => console.log(`Rahini API listening on port ${config.port}`));
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 65000; // longer than the load balancer's idle timeout

let closing = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    console.log('Shutting down: finishing requests in progress.');
    server.close(async () => {
      await stopWorker();
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 20000).unref();
  });
}
