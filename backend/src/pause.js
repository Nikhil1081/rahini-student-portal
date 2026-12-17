// Service pause: the administrator can stop the app for students (for example
// when a contract ends) without deleting any data. The administrator keeps full
// access. Set in Admin > Settings, or SERVICE_PAUSED=true in the environment.
import { system } from './db.js';

const DEFAULT_MESSAGE = 'This service is paused. Please contact the college office.';
let cached = { at: 0, paused: false, message: DEFAULT_MESSAGE };

export async function pauseState() {
  if (['1', 'true', 'yes'].includes(String(process.env.SERVICE_PAUSED || '').toLowerCase())) {
    return { paused: true, message: process.env.SERVICE_PAUSED_MESSAGE || DEFAULT_MESSAGE, source: 'environment' };
  }
  if (Date.now() - cached.at < 5000) return cached;
  const { rows } = await system((q) => q("select key, value from app_settings where key in ('service_paused', 'service_paused_message')"));
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  cached = { at: Date.now(), paused: map.service_paused === true, message: map.service_paused_message || DEFAULT_MESSAGE, source: 'settings' };
  return cached;
}
export const clearPauseCache = () => { cached.at = 0; };

export const pausedBody = (s) => ({ error: s.message, code: 'service_paused' });

/** Blocks public student routes (registration, password recovery, referral links) while paused. */
export function blockWhenPaused(req, res, next) {
  pauseState().then((s) => (s.paused ? res.status(503).json(pausedBody(s)) : next())).catch(next);
}
