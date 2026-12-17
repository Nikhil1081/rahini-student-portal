import { migrate } from './db.js';
import { createApp } from './app.js';
import { seedDemo } from './seed.js';
import { bootstrapAdmin } from './admin.js';

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is required. Set it in the environment.');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required.');
  process.exit(1);
}

await migrate();
await bootstrapAdmin();
if (process.env.SEED_DEMO === 'true') await seedDemo();

const port = Number(process.env.PORT) || 4000;
createApp().listen(port, () => console.log(`Rahini API listening on port ${port}`));
