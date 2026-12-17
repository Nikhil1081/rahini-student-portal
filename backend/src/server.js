import { config, validateConfig } from './config.js';

const problems = validateConfig();
if (problems.length) {
  console.error('The server cannot start until these settings are fixed:\n- ' + problems.join('\n- '));
  process.exit(1);
}

const { migrate, pool } = await import('./db.js');
const { runBackfills } = await import('./backfill.js');
const { bootstrapAdmin } = await import('./admin.js');
const { seedDemo } = await import('./seed.js');
const { createApp } = await import('./app.js');
const { startWorker, stopWorker } = await import('./jobs.js');
const { startMonitor } = await import('./monitor.js');
const { listenForKeyChanges } = await import('./apiKeys.js');
const { verifySmtp } = await import('./mailer.js');

await migrate();
await runBackfills();
await bootstrapAdmin();
if (config.seedDemo) await seedDemo();
await listenForKeyChanges().catch((err) => console.error('API key change listener not started:', err.message));

const smtp = await verifySmtp();
console.log(smtp.ok ? 'SMTP login verified.' : `Email delivery is not active: ${smtp.reason}. Emails stay queued until SMTP works.`);

if (config.workerEnabled) {
  await startWorker();
  startMonitor();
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
