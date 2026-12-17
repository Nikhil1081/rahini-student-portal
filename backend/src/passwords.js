// Argon2id password hashing (OWASP settings: 19 MiB memory, 2 passes, 1 lane).
// Old bcrypt hashes still verify and are upgraded to Argon2id at the next login.
// A semaphore caps parallel hashes: each one holds 19 MiB, so 1,000 logins at
// once must queue rather than take 19 GB of memory.
import argon2 from 'argon2';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

const OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

let active = 0;
const waiting = [];
async function withSlot(fn) {
  if (active >= config.hashConcurrency) await new Promise((r) => waiting.push(r));
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  }
}
export const hashQueueDepth = () => waiting.length;

export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Use at least 8 characters.';
  if (pw.length > 128) return 'Use at most 128 characters.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Use at least one letter and one number.';
  return null;
}

export const hashPassword = (pw) => withSlot(() => argon2.hash(pw, OPTIONS));

// A fixed dummy hash so a login for an unknown email takes as long as a real one.
let dummy = null;
async function dummyHash() {
  if (!dummy) dummy = await hashPassword('not-a-real-password-1');
  return dummy;
}

/** Returns { ok, needsRehash }. */
export async function verifyPassword(stored, pw) {
  if (typeof pw !== 'string' || pw.length > 128) return { ok: false, needsRehash: false };
  if (!stored) {
    await withSlot(async () => argon2.verify(await dummyHash(), pw).catch(() => false));
    return { ok: false, needsRehash: false };
  }
  if (stored.startsWith('$argon2')) {
    const ok = await withSlot(() => argon2.verify(stored, pw).catch(() => false));
    return { ok, needsRehash: ok && argon2.needsRehash(stored, OPTIONS) };
  }
  if (stored.startsWith('$2')) {
    const ok = await withSlot(() => bcrypt.compare(pw, stored));
    return { ok, needsRehash: ok };
  }
  return { ok: false, needsRehash: false };
}
