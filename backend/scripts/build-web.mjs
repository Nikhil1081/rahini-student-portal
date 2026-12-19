// Builds the website (the same app as the APK, for browsers) into web-dist/.
// Runs automatically after `npm install` on Render (RENDER is set there) or
// when BUILD_WEB=1. Elsewhere (tests, local development) it does nothing.
import { execSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.RENDER && process.env.BUILD_WEB !== '1') process.exit(0);
const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(here, '..', '..', 'mobile');
const out = path.resolve(here, '..', 'web-dist');
if (!existsSync(path.join(mobile, 'package.json'))) { console.warn('mobile/ not found: website not built.'); process.exit(0); }
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, EXPO_PUBLIC_API_URL: '/api', EXPO_NO_TELEMETRY: '1', CI: '1' } });
try {
  run('npm ci --no-audit --no-fund', mobile);
  rmSync(out, { recursive: true, force: true });
  run(`npx expo export --platform web --output-dir "${out}"`, mobile);
  console.log('Website built into web-dist/.');
} catch (err) {
  // The API must still deploy if the website build fails; the error is in the build log.
  console.error('Website build failed:', err.message);
}
