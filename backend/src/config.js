// All configuration comes from environment variables. Nothing secret is hard-coded.
// See .env.example for every variable and what it does.

const env = process.env;
const bool = (v, d = false) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const int = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  nodeEnv: env.NODE_ENV || 'development',
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: int(env.PORT, 4000),

  // Public base URLs used inside emails and referral links.
  apiPublicUrl: (env.API_PUBLIC_URL || `http://localhost:${int(env.PORT, 4000)}`).replace(/\/$/, ''),
  appName: env.APP_NAME || 'Rahini Student Portal',
  collegeName: env.COLLEGE_NAME || 'Rahini Paramedical College',

  databaseUrl: env.DATABASE_URL,
  databaseSsl: bool(env.DATABASE_SSL),
  databaseSslVerify: false,
  // One-time move to another database (see moveDatabase.js). Keep it set afterwards:
  // once the move is complete this is the database the server runs on.
  newDatabaseUrl: env.NEW_DATABASE_URL || '',
  dbPoolMax: int(env.DB_POOL_MAX, 20),
  dbStorageLimitMb: int(env.DB_STORAGE_LIMIT_MB, 1024),

  jwtSecret: env.JWT_SECRET,
  accessTokenMinutes: int(env.ACCESS_TOKEN_MINUTES, 15),
  // Students stay signed in: the session renews on every use, valid this many days after the last use.
  refreshTokenDays: int(env.REFRESH_TOKEN_DAYS, 365),
  adminRefreshTokenDays: int(env.ADMIN_REFRESH_TOKEN_DAYS, 1),

  // AES-256-GCM key for personal data at rest (32 bytes, base64), and a separate
  // HMAC key for searchable "blind indexes" of encrypted values.
  dataKey: env.DATA_ENCRYPTION_KEY,
  dataKeyId: env.DATA_ENCRYPTION_KEY_ID || 'k1',
  dataOldKeys: env.DATA_ENCRYPTION_OLD_KEYS || '', // 'k0:base64,k00:base64' for rotation
  blindIndexKey: env.BLIND_INDEX_KEY,

  adminEmail: String(env.ADMIN_EMAIL || 'nikhilofficial1324@gmail.com').trim().toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD || '',
  adminRequireMfa: bool(env.ADMIN_REQUIRE_MFA, true),
  adminMfaReset: bool(env.ADMIN_MFA_RESET, false),

  // Rahini College owner (COLLEGE_OWNER). The account is created at start-up and
  // receives a single-use invitation link to choose a private password.
  // OWNER_TEMP_PASSWORD (optional) sets a temporary password that must be changed at first login.
  ownerEmail: String(env.OWNER_EMAIL ?? 'balaji.vj11@gmail.com').trim().toLowerCase(),
  ownerName: env.OWNER_NAME || 'Rahini College Owner',
  ownerTempPassword: env.OWNER_TEMP_PASSWORD || '',
  // One-time: sets the owner's password to this value at start-up (no forced change). Remove after the deploy.
  ownerSetPassword: env.OWNER_SET_PASSWORD || '',
  ownerRequireMfa: bool(env.OWNER_REQUIRE_MFA, false),
  ownerInviteHours: int(env.OWNER_INVITE_HOURS, 72),

  // Email (SMTP from the owner's own provider account). Unset = emails stay queued.
  smtp: {
    host: env.SMTP_HOST || '',
    port: int(env.SMTP_PORT, 587),
    secure: bool(env.SMTP_SECURE, false),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || '',
    replyTo: env.MAIL_REPLY_TO || ''
  },
  mailDailyQuota: int(env.MAIL_DAILY_QUOTA, 450),
  adminNotifyEmail: String(env.ADMIN_NOTIFY_EMAIL || env.ADMIN_EMAIL || 'nikhilofficial1324@gmail.com').trim().toLowerCase(),

  // Referral codes and links. Off: students refer friends only with "Refer a friend";
  // a friend who registers with the same mobile or email is still linked automatically.
  referralCodesEnabled: bool(env.REFERRAL_CODES_ENABLED, false),
  seedDemo: bool(env.SEED_DEMO),
  // Generates the 30 + 300 demonstration records at start-up (idempotent, flagged is_demo).
  seedDemoReferrals: bool(env.SEED_DEMO_REFERRALS),
  corsOrigins: env.CORS_ORIGIN ? env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean) : null,
  trustProxy: int(env.TRUST_PROXY, 1),

  // Traffic management.
  maxInflight: int(env.MAX_INFLIGHT, 300),
  rateLimitMultiplier: Math.max(0.1, Number(env.RATE_LIMIT_MULTIPLIER || 1)),
  hashConcurrency: int(env.HASH_CONCURRENCY, 4),

  whatsappToken: env.WHATSAPP_TOKEN || '',
  whatsappPhoneId: env.WHATSAPP_PHONE_NUMBER_ID || '',
  adminWhatsapp: env.ADMIN_WHATSAPP || '919945344559',

  razorpayKeyId: env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: env.RAZORPAY_KEY_SECRET || '',

  multiTenant: bool(env.MULTI_TENANT_ENABLED, false),
  workerEnabled: bool(env.WORKER_ENABLED, true)
};

export const smtpConfigured = () => Boolean(config.smtp.host && config.smtp.from);

/** Stops the server at start-up when a required secret is missing or weak. */
export function validateConfig() {
  const problems = [];
  if (!config.databaseUrl) problems.push('DATABASE_URL is required.');
  if (!config.jwtSecret || config.jwtSecret.length < 32) problems.push('JWT_SECRET is required (at least 32 characters).');
  const keyBytes = config.dataKey ? Buffer.from(config.dataKey, 'base64').length : 0;
  if (keyBytes !== 32) problems.push('DATA_ENCRYPTION_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32).');
  const bidxBytes = config.blindIndexKey ? Buffer.from(config.blindIndexKey, 'base64').length : 0;
  if (bidxBytes < 32) problems.push('BLIND_INDEX_KEY must be at least 32 random bytes, base64-encoded (openssl rand -base64 32).');
  if (config.dataKey && config.blindIndexKey && config.dataKey === config.blindIndexKey) problems.push('BLIND_INDEX_KEY must differ from DATA_ENCRYPTION_KEY.');
  if (config.adminPassword && config.adminPassword.length < 12) problems.push('ADMIN_PASSWORD must be at least 12 characters.');
  if (config.ownerTempPassword && config.ownerTempPassword.length < 12) problems.push('OWNER_TEMP_PASSWORD must be at least 12 characters.');
  if (config.ownerEmail && config.ownerEmail === config.adminEmail) problems.push('OWNER_EMAIL must differ from ADMIN_EMAIL.');
  if (config.smtp.host && !config.smtp.from) problems.push('MAIL_FROM is required when SMTP_HOST is set.');
  return problems;
}
