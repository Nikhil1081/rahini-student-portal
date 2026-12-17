// Field-level encryption (AES-256-GCM), blind indexes and random tokens.
//
// Ciphertext format: "<keyId>.<iv>.<tag>.<data>" (base64url parts). The key id
// lets old data keep decrypting after DATA_ENCRYPTION_KEY is rotated.
// Blind index: HMAC-SHA256(BLIND_INDEX_KEY, normalised value), so the database
// can find an exact phone number or email without storing it readable.
import crypto from 'node:crypto';
import { config } from './config.js';

let keys = null;
function keyRing() {
  if (keys) return keys;
  keys = new Map();
  keys.set(config.dataKeyId, Buffer.from(config.dataKey || '', 'base64'));
  for (const part of config.dataOldKeys.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [id, b64] = part.split(':');
    if (id && b64) keys.set(id, Buffer.from(b64, 'base64'));
  }
  return keys;
}

export function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const key = keyRing().get(config.dataKeyId);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [config.dataKeyId, iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.');
}

export function decrypt(value) {
  if (!value) return null;
  const [keyId, iv, tag, data] = String(value).split('.');
  const key = keyRing().get(keyId);
  if (!key || !iv || !tag || data === undefined) throw new Error('Cannot decrypt: unknown key or bad format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

/** Decrypt for display; a damaged value shows as unavailable instead of failing the whole page. */
export function decryptSafe(value) {
  try { return decrypt(value); } catch { return null; }
}

export const normMobile = (v) => String(v || '').replace(/[\s\-()]/g, '');
export const normEmail = (v) => String(v || '').trim().toLowerCase();

/** Last 10 digits, so +91 98xxxxxxxx and 98xxxxxxxx match each other. */
export function mobileKey(v) {
  const digits = normMobile(v).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function blindIndex(kind, value) {
  if (!value) return null;
  return crypto.createHmac('sha256', Buffer.from(config.blindIndexKey, 'base64')).update(`${kind}:${value}`).digest('base64url');
}
export const mobileIndex = (v) => blindIndex('mobile', mobileKey(v));
export const emailIndex = (v) => blindIndex('email', normEmail(v));

/** Masked display: 98******10 */
export function maskMobile(v) {
  const s = normMobile(v);
  return s.length < 4 ? '****' : `${s.slice(0, 2)}${'*'.repeat(Math.max(2, s.length - 4))}${s.slice(-2)}`;
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
export function referralCode(length = 7) {
  let out = '';
  while (out.length < length) {
    for (const b of crypto.randomBytes(length * 2)) {
      if (b < 256 - (256 % CODE_ALPHABET.length)) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
      if (out.length === length) break;
    }
  }
  return out;
}
