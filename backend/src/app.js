import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import crypto from 'node:crypto';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { webSession } from './webSession.js';
import { config } from './config.js';
import { pool, system } from './db.js';
import { measure } from './metrics.js';
import { limit, priority } from './limits.js';
import { auth } from './routes/auth.js';
import { student } from './routes/student.js';
import { admin, download } from './routes/admin.js';
import { staff, files } from './routes/staff.js';
import { service } from './routes/service.js';
import { pages } from './routes/pages.js';

// Never let secrets, tokens or personal data reach logs.
const scrub = (s) => String(s || '')
  .replace(/(token|password|secret|key|authorization)=([^&\s]+)/gi, '$1=***')
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
  .replace(/\+?\d{10,13}/g, '<number>')
  .slice(0, 500);

// The website: the same app as the APK, built for browsers (web-dist/), served
// from this server so the site and the API share one origin.
const WEB_DIR = process.env.WEB_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web-dist');
const WEB_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    req.id = /^[A-Za-z0-9-]{8,64}$/.test(req.get('x-request-id') || '') ? req.get('x-request-id') : crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.use(helmet({
    contentSecurityPolicy: false, // pages set their own strict CSP; the API returns JSON
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: config.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false
  }));
  app.use(compression({ threshold: 1024 }));
  app.use(cors({ origin: config.corsOrigins || true, exposedHeaders: ['Retry-After', 'RateLimit', 'X-Request-Id', 'Content-Disposition'] }));

  // Liveness and readiness, outside every limit.
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/health/ready', async (req, res) => {
    try {
      await Promise.race([pool.query('select 1'), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 2000))]);
      res.json({ ok: true, database: 'up' });
    } catch {
      res.status(503).json({ ok: false, database: 'down' });
    }
  });

  app.use(measure);
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Authorization');
    next();
  });

  // A broad per-IP ceiling (generous: a college may share one public IP).
  app.use(limit({ name: 'ip', windowMs: 60000, max: 1200 }));

  app.use('/api', webSession);
  app.use('/api/auth', auth);
  app.use('/api/admin', priority('normal'), admin);
  app.use('/api/download', download);
  app.use('/api/staff', priority('normal'), staff);
  app.use('/api/files', files);
  app.use('/api/v1/service', priority('normal'), service);
  app.use('/api', priority('normal'), student);
  const hasWeb = existsSync(path.join(WEB_DIR, 'index.html'));
  const sendIndex = (req, res) => {
    res.set('Content-Security-Policy', WEB_CSP);
    res.set('Cache-Control', 'no-cache');
    res.set('Referrer-Policy', 'same-origin');
    res.sendFile(path.join(WEB_DIR, 'index.html'));
  };
  if (hasWeb) {
    app.get(['/', '/index.html'], sendIndex);
    app.use(express.static(WEB_DIR, {
      index: false,
      setHeaders(res, p) { res.setHeader('Cache-Control', /[\\/]_expo[\\/]|[\\/]assets[\\/]/.test(p) ? 'public, max-age=31536000, immutable' : 'no-cache'); }
    }));
  }
  app.use('/', pages);
  // Any other browser address opens the website (it handles its own screens).
  if (hasWeb) app.get(/^\/(?!api\/).*/, (req, res, next) => (req.accepts('html') ? sendIndex(req, res) : next()));

  app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request body.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
    if (err.code === '23505') return res.status(409).json({ error: 'That record already exists.' });
    if (err.code === '22P02') return res.status(404).json({ error: 'Not found.' });
    if (err.code === '57014' || /timeout/i.test(err.message)) {
      res.setHeader('Retry-After', '5');
      return res.status(503).json({ error: 'The server is busy. Please try again.' });
    }
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.originalUrl.split('?')[0];
    console.error('[%s] %s %s: %s', req.id, req.method, route, scrub(err.stack || err.message));
    system((q) => q('insert into error_log (route, message, request_id) values ($1, $2, $3)', [`${req.method} ${route}`, scrub(err.message), req.id]))
      .catch(() => {});
    res.status(500).json({ error: 'Something went wrong. Please try again.', requestId: req.id });
  });

  return app;
}
