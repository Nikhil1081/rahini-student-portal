import { Router } from 'express';
import { config } from '../config.js';
import { withContext } from '../db.js';
import { emailIndex, encrypt, mobileIndex, mobileKey, normEmail, normMobile, randomToken, sha256 } from '../crypto.js';
import { hashPassword, passwordProblem, verifyPassword } from '../passwords.js';
import { createSession, isAdminRow, isOwnerRow, isStaffRow, refreshSession, revokeAllSessions, revokeSessionByToken, signMfaToken, verifyMfaToken } from '../sessions.js';
import { enqueueEmail } from '../jobs.js';
import { audit } from '../audit.js';
import { verifyCode } from '../totp.js';
import { decrypt } from '../crypto.js';
import { assignReferralCode } from '../backfill.js';
import { invalidateUser, requireAuth } from '../authz.js';
import { idempotent, limit, priority } from '../limits.js';
import { EMAIL_RE, MOBILE_RE, bad, meta, str, wrap } from '../http.js';
import { publicUser } from '../users.js';
import { blockWhenPaused, pauseState, pausedBody } from '../pause.js';

export const auth = Router();

const RESET_TTL_MIN = 15;
const VERIFY_TTL_HOURS = 24;
const COOLDOWN_S = 60;
const LOCK_AFTER = 5;
const LOCK_MIN = 15;
const GENERIC_FORGOT = `If an account exists for this email, we have sent a password reset link. It works once and expires in ${RESET_TTL_MIN} minutes.`;
const LOGIN_FAILED = 'Email or password is incorrect.';

const critical = priority('critical');

async function issueEmailToken(q, userId, purpose, createdBy = 'user') {
  const token = randomToken(32);
  // A new link replaces any earlier unused link of the same kind.
  await q("update email_tokens set used_at = now() where user_id = $1 and purpose = $2 and used_at is null", [userId, purpose]);
  await q(
    `insert into email_tokens (user_id, purpose, token_hash, expires_at, created_by)
     values ($1, $2, $3, now() + make_interval(mins => $4), $5)`,
    [userId, purpose, sha256(token), purpose === 'reset' ? RESET_TTL_MIN : purpose === 'invite' ? config.ownerInviteHours * 60 : VERIFY_TTL_HOURS * 60, createdBy]
  );
  return token;
}
export { issueEmailToken };

export const verifyUrl = (token) => `${config.apiPublicUrl}/verify-email?token=${token}`;
export const resetUrl = (token) => `${config.apiPublicUrl}/reset-password?token=${token}`;

/* ---------- Registration ---------- */
auth.post('/register', blockWhenPaused, critical, limit({ name: 'register', windowMs: 10 * 60000, max: 300 }), idempotent('register'), wrap(async (req, res) => {
  const fullName = str(req.body?.fullName, 120);
  const email = normEmail(req.body?.email);
  const mobile = normMobile(req.body?.mobile);
  const courseId = str(req.body?.courseId, 20);
  const password = req.body?.password;
  const code = str(req.body?.referralCode, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');

  if (fullName.length < 2) return bad(res, 'Enter your full name.');
  if (!EMAIL_RE.test(email) || email.length > 254) return bad(res, 'Enter a valid email address.');
  if (!MOBILE_RE.test(mobile)) return bad(res, 'Enter a mobile number with 10 to 13 digits.');
  const pw = passwordProblem(password);
  if (pw) return bad(res, pw);
  if (email === config.adminEmail || (config.ownerEmail && email === config.ownerEmail)) return bad(res, 'This email address cannot be used to register.', 409);

  // Hash outside the transaction: the CPU work should not hold a database connection.
  const hash = await hashPassword(password);
  const mBidx = mobileIndex(mobile);
  const eBidx = emailIndex(email);

  const result = await withContext('auth', null, async (q) => {
    const course = await q('select id, code from courses where id = $1 and active', [courseId]);
    if (!course.rows.length) return { error: 'Choose a diploma course.' };

    // Serialise sign-ups for the same email or mobile so two at once cannot both pass.
    await q('select pg_advisory_xact_lock(hashtext($1)), pg_advisory_xact_lock(hashtext($2))', [`email:${email}`, `mobile:${mBidx}`]);
    const dup = await q('select 1 from users where email = $1 or mobile_bidx = $2 limit 1', [email, mBidx]);
    if (dup.rows.length) return { conflict: true };

    await q.setContext('system', null);
    const programOn = (await q("select value from app_settings where key = 'referral_program_enabled'")).rows[0]?.value !== false;

    let referrer = null;
    if (code && programOn && config.referralCodesEnabled) {
      const r = await q(
        `select id, full_name, email, mobile_bidx from users
         where referral_code = $1 and role = 'student' and status = 'active' and not is_demo`, [code]);
      if (!r.rows.length) return { error: 'That referral code was not found. Check it, or leave it empty.' };
      referrer = r.rows[0];
      if (referrer.email === email || (referrer.mobile_bidx && referrer.mobile_bidx === mBidx)) {
        return { error: 'You cannot use your own referral code.' };
      }
    }

    const ins = await q(
      `insert into users (student_id, full_name, email, mobile_enc, mobile_bidx, course_id, password_hash, password_changed_at)
       values ('RPMC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('student_number_seq')::text, 4, '0'),
               $1, $2, $3, $4, $5, $6, now())
       returning *`,
      [fullName, email, encrypt(mobile), mBidx, courseId, hash]
    );
    const user = ins.rows[0];
    user.referral_code = await assignReferralCode(q, user.id);

    // A matching "refer a friend" lead links the student even without a code.
    const lead = await q(
      `select id, referrer_id from referrals
       where registered_user_id is null and status <> 'closed' and (friend_mobile_bidx = $1 or friend_email_bidx = $2)
       order by created_at asc limit 1 for update`, [mBidx, eBidx]);
    let source = 'code';
    let leadId = null;
    if (lead.rows.length) {
      leadId = lead.rows[0].id;
      if (!referrer && programOn) {
        const r = await q("select id, full_name, email, mobile_bidx from users where id = $1 and role = 'student' and status = 'active'", [lead.rows[0].referrer_id]);
        if (r.rows[0] && r.rows[0].id !== user.id) { referrer = r.rows[0]; source = 'lead_match'; }
      }
      await q(`update referrals set registered_user_id = $1, registered_at = now(), updated_at = now(),
                 status = case when status in ('new', 'contacted') then 'registered' else status end where id = $2`, [user.id, leadId]);
    }

    if (referrer) {
      // Unique on referee_id: one referral assignment per student, even under races.
      await q(
        `insert into referral_registrations (referee_id, referrer_id, code_used, source, lead_id)
         values ($1, $2, $3, $4, $5) on conflict (referee_id) do nothing`,
        [user.id, referrer.id, source === 'code' ? code : null, source, leadId]);
      await q('update users set referred_by = $1 where id = $2', [referrer.id, user.id]);
      await enqueueEmail(q, 'referral_registered', referrer.email, { name: referrer.full_name, friendName: fullName });
    }

    const token = await issueEmailToken(q, user.id, 'verify');
    await enqueueEmail(q, 'verify_email', email, { name: fullName, url: verifyUrl(token) });
    await enqueueEmail(q, 'welcome', email, { name: fullName, studentId: user.student_id, referralCode: user.referral_code });
    await q.setContext('auth', null);
    const session = await createSession(q, user, meta(req));
    await q(`insert into login_events (user_id, success, reason, ip, user_agent) values ($1, true, 'registered', $2, $3)`,
      [user.id, req.ip || null, String(req.get('user-agent') || '').slice(0, 300)]);
    return { user, session, referred: Boolean(referrer) };
  });

  if (result.error) return bad(res, result.error);
  if (result.conflict) return bad(res, 'An account with this email or mobile number already exists. Log in or reset your password.', 409);
  res.status(201).json({ user: publicUser(result.user, mobile), ...result.session, referred: result.referred });
}));

/* ---------- Login ---------- */
function deviceKey(ip, ua) {
  const net = String(ip || '').includes(':') ? String(ip).split(':').slice(0, 4).join(':') : String(ip || '').split('.').slice(0, 3).join('.');
  const family = /android/i.test(ua) ? 'android' : /iphone|ipad/i.test(ua) ? 'ios' : /windows/i.test(ua) ? 'windows' : /mac os/i.test(ua) ? 'mac' : /okhttp|expo/i.test(ua) ? 'app' : 'other';
  return { net, family };
}

auth.post('/login', critical, limit({ name: 'login-ip', windowMs: 60000, max: 300 }), wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  const password = String(req.body?.password ?? '');
  const eBidx = emailIndex(email || '-');

  const locked = await withContext('auth', null, async (q) => {
    const t = await q('select locked_until from login_throttle where email_bidx = $1', [eBidx]);
    return t.rows[0]?.locked_until && new Date(t.rows[0].locked_until) > new Date() ? t.rows[0].locked_until : null;
  });
  if (locked) {
    const mins = Math.max(1, Math.ceil((new Date(locked) - Date.now()) / 60000));
    return res.status(429).set('Retry-After', String(mins * 60)).json({ error: `Too many attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or reset your password.` });
  }

  const user = (await withContext('auth', null, (q) => q('select * from users where email = $1', [email]))).rows[0];
  const { ok, needsRehash } = await verifyPassword(user?.password_hash, password);
  const m = meta(req);

  if (!ok) {
    await withContext('auth', null, async (q) => {
      await q(
        `insert into login_throttle (email_bidx, failures, window_start) values ($1, 1, now())
         on conflict (email_bidx) do update set
           failures = case when login_throttle.window_start < now() - interval '15 minutes' then 1 else login_throttle.failures + 1 end,
           window_start = case when login_throttle.window_start < now() - interval '15 minutes' then now() else login_throttle.window_start end,
           locked_until = case when (case when login_throttle.window_start < now() - interval '15 minutes' then 1 else login_throttle.failures + 1 end) >= $2
                               then now() + make_interval(mins => $3) else login_throttle.locked_until end`,
        [eBidx, LOCK_AFTER, LOCK_MIN]);
      await q(`insert into login_events (user_id, email_bidx, success, reason, ip, user_agent) values ($1, $2, false, 'bad_password', $3, $4)`,
        [user?.id || null, eBidx, m.ip || null, m.userAgent.slice(0, 300)]);
      if (user && isAdminRow(user)) await audit(q, { actorId: user.id, actor: 'admin', action: 'admin_login_failed', ip: m.ip, details: { role: 'SUPER_ADMIN' } });
      if (user && isOwnerRow(user)) await audit(q, { actorId: user.id, actor: 'owner', action: 'owner_login_failed', ip: m.ip, details: { role: 'COLLEGE_OWNER' } });
    });
    return res.status(401).json({ error: LOGIN_FAILED });
  }

  if (user.is_demo) return res.status(401).json({ error: LOGIN_FAILED }); // demonstration records cannot sign in
  if (user.status !== 'active') return res.status(403).json({ error: 'This account is suspended. Contact the college office.', code: 'suspended' });
  if (!isAdminRow(user)) {
    const ps = await pauseState();
    if (ps.paused) return res.status(503).json(pausedBody(ps));
  }

  const out = await withContext('auth', null, async (q) => {
    await q('delete from login_throttle where email_bidx = $1', [eBidx]);
    if (needsRehash) await q('update users set password_hash = $2 where id = $1', [user.id, await hashPassword(password)]);

    if (isStaffRow(user) && user.mfa_enabled_at) return { mfa: signMfaToken(user) };

    const session = await createSession(q, user, m);
    await recordSuccess(q, user, m);
    return { session };
  });

  if (out.mfa) return res.json({ mfaRequired: true, mfaToken: out.mfa });
  res.json({ user: publicUser(user, user.mobile_enc ? decrypt(user.mobile_enc) : null), ...out.session });
}));

async function recordSuccess(q, user, m) {
  const recent = await q(`select ip, user_agent from login_events where user_id = $1 and success order by created_at desc limit 20`, [user.id]);
  const now = deviceKey(m.ip, m.userAgent);
  const known = recent.rows.some((r) => {
    const d = deviceKey(r.ip, r.user_agent || '');
    return d.net === now.net || d.family === now.family;
  });
  const newDevice = recent.rows.length > 0 && !known;
  await q(`insert into login_events (user_id, success, reason, ip, user_agent, new_device) values ($1, true, 'login', $2, $3, $4)`,
    [user.id, m.ip || null, m.userAgent.slice(0, 300), newDevice]);
  await q('update users set last_login_at = now() where id = $1', [user.id]);
  if (newDevice) {
    await enqueueEmail(q, 'suspicious_login', user.email,
      { name: user.full_name, when: new Date().toUTCString(), device: now.family === 'other' ? null : now.family },
      { dedupeKey: `newdevice:${user.id}:${new Date().toISOString().slice(0, 13)}` });
  }
  if (isAdminRow(user)) await audit(q, { actorId: user.id, actor: 'admin', action: 'admin_login', ip: m.ip, details: { newDevice, role: 'SUPER_ADMIN' } });
  if (isOwnerRow(user)) await audit(q, { actorId: user.id, actor: 'owner', action: 'owner_login', ip: m.ip, details: { newDevice, role: 'COLLEGE_OWNER' } });
}

/* ---------- Two-factor step (administrator) ---------- */
auth.post('/mfa', critical, limit({ name: 'mfa', windowMs: 5 * 60000, max: 10 }), wrap(async (req, res) => {
  let p;
  try { p = verifyMfaToken(String(req.body?.mfaToken || '')); } catch { return res.status(401).json({ error: 'The sign-in step expired. Log in again.' }); }
  const m = meta(req);
  const out = await withContext('auth', null, async (q) => {
    const u = (await q('select * from users where id = $1 for update', [p.sub])).rows[0];
    if (!u || u.token_version !== p.tv || !u.mfa_secret_enc) return { error: 'The sign-in step expired. Log in again.' };
    const step = verifyCode(decrypt(u.mfa_secret_enc), String(req.body?.code || '').trim(), u.mfa_last_step);
    if (step === null) {
      await audit(q, { actorId: u.id, actor: isOwnerRow(u) ? 'owner' : 'admin', action: isOwnerRow(u) ? 'owner_mfa_failed' : 'admin_mfa_failed', ip: m.ip });
      return { error: 'That code is not valid. Use the current 6-digit code from your authenticator app.' };
    }
    await q('update users set mfa_last_step = $2 where id = $1', [u.id, step]);
    const session = await createSession(q, u, m);
    await recordSuccess(q, u, m);
    return { user: u, session };
  });
  if (out.error) return res.status(401).json({ error: out.error });
  res.json({ user: publicUser(out.user, out.user.mobile_enc ? decrypt(out.user.mobile_enc) : null), ...out.session });
}));

/* ---------- Session renewal and sign-out ---------- */
auth.post('/refresh', limit({ name: 'refresh', windowMs: 60000, max: 120 }), wrap(async (req, res) => {
  const out = await refreshSession(String(req.body?.refreshToken || ''), meta(req));
  if (out.error === 'retry') return res.status(409).json({ error: 'Refresh already in progress.', code: 'refresh_retry' });
  if (out.error === 'suspended') return res.status(403).json({ error: 'This account is suspended. Contact the college office.', code: 'suspended' });
  if (out.error) return res.status(401).json({ error: 'Please log in again.', code: 'session_ended' });
  res.json(out.session);
}));

auth.post('/logout', wrap(async (req, res) => {
  await revokeSessionByToken(String(req.body?.refreshToken || ''));
  res.json({ ok: true });
}));

/* ---------- Password recovery (email link) ---------- */
auth.post('/forgot', blockWhenPaused, critical, limit({ name: 'forgot-ip', windowMs: 10 * 60000, max: 100 }), wrap(async (req, res) => {
  const email = normEmail(req.body?.email);
  if (EMAIL_RE.test(email)) {
    await withContext('auth', null, async (q) => {
      const u = (await q('select id, full_name, email, status, reset_requested_at from users where email = $1 for update', [email])).rows[0];
      // Same answer whether or not the account exists; cooldown is silent.
      if (!u || u.status !== 'active') return;
      if (u.reset_requested_at && Date.now() - new Date(u.reset_requested_at).getTime() < COOLDOWN_S * 1000) return;
      await q('update users set reset_requested_at = now() where id = $1', [u.id]);
      const token = await issueEmailToken(q, u.id, 'reset');
      await enqueueEmail(q, 'password_reset', u.email, { name: u.full_name, url: resetUrl(token) });
    });
  }
  res.json({ message: GENERIC_FORGOT, cooldownSeconds: COOLDOWN_S });
}));

/** Shared by the API and the reset web page. Returns an error message or null. */
export async function resetWithToken(token, password, m) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return 'This reset link is not valid. Request a new one.';
  const pw = passwordProblem(password);
  if (pw) return pw;
  const hash = await hashPassword(password);
  return withContext('auth', null, async (q) => {
    const t = (await q(
      `select t.id, t.user_id, t.expires_at, t.used_at, t.purpose, u.email, u.full_name, u.status, u.is_demo
       from email_tokens t join users u on u.id = t.user_id
       where t.token_hash = $1 and t.purpose in ('reset', 'invite') for update of t`, [sha256(token)])).rows[0];
    if (!t || t.used_at) return 'This reset link has already been used or replaced. Request a new one.';
    if (new Date(t.expires_at) <= new Date()) return 'This reset link has expired. Request a new one.';
    if (t.status !== 'active' || t.is_demo) return 'This account is suspended. Contact the college office.';
    await q('update email_tokens set used_at = now() where id = $1', [t.id]);
    // Never changes the role: an owner who resets the password stays COLLEGE_OWNER.
    await q(`update users set password_hash = $2, password_changed_at = now(), failed_logins = 0, locked_until = null,
               must_change_password = false, email_verified_at = coalesce(email_verified_at, now()) where id = $1`, [t.user_id, hash]);
    await revokeAllSessions(q, t.user_id);
    await q('delete from login_throttle where email_bidx = $1', [emailIndex(t.email)]);
    await enqueueEmail(q, 'password_changed', t.email, { name: t.full_name, when: new Date().toUTCString() });
    await audit(q, { actorId: t.user_id, actor: 'user', action: t.purpose === 'invite' ? 'invitation_accepted' : 'password_reset', targetType: 'user', targetId: t.user_id, ip: m.ip });
    invalidateUser(t.user_id);
    return null;
  });
}

auth.post('/reset-password', blockWhenPaused, critical, limit({ name: 'reset-ip', windowMs: 10 * 60000, max: 30 }), wrap(async (req, res) => {
  const err = await resetWithToken(String(req.body?.token || ''), req.body?.password, meta(req));
  if (err) return bad(res, err);
  res.json({ message: 'Password updated. You have been signed out everywhere; log in with your new password.' });
}));

// Older app versions used 6-digit codes; codes are no longer issued.
auth.post('/reset', (req, res) => res.status(410).json({ error: 'Password reset now uses an email link. Tap "Forgot password" and open the link we email you.' }));

/* ---------- Email verification ---------- */
export async function verifyEmailToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return 'This link is not valid.';
  return withContext('auth', null, async (q) => {
    const t = (await q(`select id, user_id, expires_at, used_at from email_tokens where token_hash = $1 and purpose = 'verify' for update`, [sha256(token)])).rows[0];
    if (!t) return 'This link is not valid.';
    if (t.used_at) {
      const v = (await q('select email_verified_at from users where id = $1', [t.user_id])).rows[0];
      return v?.email_verified_at ? null : 'This link has been replaced by a newer one. Use the latest email.';
    }
    if (new Date(t.expires_at) <= new Date()) return 'This link has expired. Request a new one from the app.';
    await q('update email_tokens set used_at = now() where id = $1', [t.id]);
    await q('update users set email_verified_at = coalesce(email_verified_at, now()) where id = $1', [t.user_id]);
    return null;
  });
}

auth.post('/verify-email/resend', requireAuth, limit({ name: 'verify-resend', windowMs: 60 * 60000, max: 5, by: 'user' }), wrap(async (req, res) => {
  const out = await withContext('auth', null, async (q) => {
    const u = (await q('select id, full_name, email, email_verified_at, verify_requested_at from users where id = $1 for update', [req.user.sub])).rows[0];
    if (!u) return { error: 'Account not found.' };
    if (u.email_verified_at) return { already: true };
    if (u.verify_requested_at && Date.now() - new Date(u.verify_requested_at).getTime() < COOLDOWN_S * 1000) {
      return { wait: Math.ceil((COOLDOWN_S * 1000 - (Date.now() - new Date(u.verify_requested_at).getTime())) / 1000) };
    }
    await q('update users set verify_requested_at = now() where id = $1', [u.id]);
    const token = await issueEmailToken(q, u.id, 'verify');
    await enqueueEmail(q, 'verify_email', u.email, { name: u.full_name, url: verifyUrl(token) });
    return { sent: true };
  });
  if (out.error) return bad(res, out.error, 404);
  if (out.already) return res.json({ message: 'Your email address is already confirmed.' });
  if (out.wait) return res.status(429).set('Retry-After', String(out.wait)).json({ error: `Please wait ${out.wait} seconds before asking again.`, retryAfter: out.wait });
  res.json({ message: 'We have sent a new confirmation link to your email.', cooldownSeconds: COOLDOWN_S });
}));
