// Small server-rendered pages opened from email links and shared referral
// links. They work in any phone browser, with or without the app installed.
// Strict Content-Security-Policy: inline script only with a per-request nonce.
import { Router } from 'express';
import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config.js';
import { withContext } from '../db.js';
import { sha256 } from '../crypto.js';
import { limit } from '../limits.js';
import { resetWithToken, verifyEmailToken } from './auth.js';
import { meta, str } from '../http.js';
import { pauseState } from '../pause.js';

export const pages = Router();

// While the service is paused, every public page shows the pause message.
pages.use(async (req, res, next) => {
  try {
    const s = await pauseState();
    if (!s.paused) return next();
    res.status(503);
    return page(res, 'Service paused', `<h1>Service paused</h1><div class="card"><p>${esc(s.message)}</p></div>`, { status: 503 });
  } catch (e) { next(e); }
});
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(res, title, body, { nonce, status = 200 } = {}) {
  res.status(status);
  res.set('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'${nonce ? `; script-src 'nonce-${nonce}'` : ''}`);
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer'); // the token in the URL must not leak to other sites
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.collegeName)}</title>
<style>
body{margin:0;background:#F6F5F1;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1F2A2A}
main{max-width:440px;margin:0 auto;padding:28px 20px}
.card{background:#fff;border:1px solid #E3E0D8;border-radius:14px;padding:22px}
.eyebrow{color:#E07A2E;font-weight:700;font-size:12px;letter-spacing:1px;text-transform:uppercase;margin:0 0 4px}
h1{color:#0B3F44;font-size:24px;margin:0 0 14px}
label{display:block;font-weight:600;margin:14px 0 6px}
.row{display:flex;gap:8px}
input{flex:1;width:100%;box-sizing:border-box;font-size:16px;padding:12px;border:1px solid #8AA4A1;border-radius:8px}
button{font-size:16px;font-weight:700;border:0;border-radius:999px;padding:13px 18px;background:#0F5C63;color:#fff;width:100%;margin-top:18px}
.ghost{background:#fff;color:#0F5C63;border:2px solid #0F5C63;width:auto;margin:0;padding:8px 12px;font-size:14px}
.meter{height:6px;border-radius:3px;background:#E3E0D8;margin-top:8px;overflow:hidden}.meter i{display:block;height:100%;width:0;background:#B42318;transition:width .2s}
.hint{font-size:14px;color:#5B6B6B;margin:6px 0 0}.err{background:#FDECEA;border:1px solid #F5C2BC;color:#8A1C12;border-radius:10px;padding:12px;margin-bottom:12px}
.ok{background:#E3F4EA;border:1px solid #B7E1C6;color:#14532D;border-radius:10px;padding:12px}
.code{font:700 28px/1.2 ui-monospace,monospace;letter-spacing:3px;color:#0B3F44;background:#E6F0EF;border-radius:10px;padding:12px;text-align:center;margin:12px 0}
a{color:#0F5C63;font-weight:600}
</style></head><body><main><p class="eyebrow">${esc(config.collegeName)}</p>${body}</main></body></html>`);
}

/* ---------- Email confirmation ---------- */
pages.get('/verify-email', limit({ name: 'verify-page', windowMs: 60000, max: 30 }), async (req, res, next) => {
  try {
    const err = await verifyEmailToken(str(req.query.token, 100));
    if (err) return page(res, 'Email confirmation', `<h1>Email not confirmed</h1><div class="card"><p class="err">${esc(err)}</p><p>Open the app and tap “Resend confirmation email”.</p></div>`, { status: 400 });
    page(res, 'Email confirmed', `<h1>Email confirmed</h1><div class="card"><p class="ok">Thank you. Your email address is confirmed.</p><p>You can close this page and return to the app.</p></div>`);
  } catch (e) { next(e); }
});

/* ---------- Password reset ---------- */
async function tokenState(token) {
  if (!token || token.length < 20) return 'invalid';
  const { rows } = await withContext('auth', null, (q) => q(
    "select expires_at, used_at from email_tokens where token_hash = $1 and purpose in ('reset', 'invite')", [sha256(token)]));
  if (!rows[0] || rows[0].used_at) return 'used';
  if (new Date(rows[0].expires_at) <= new Date()) return 'expired';
  return 'ok';
}

const resetForm = (token, nonce, error = '') => `<h1>Choose a new password</h1><div class="card">
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/reset-password" autocomplete="off">
<input type="hidden" name="token" value="${esc(token)}">
<label for="pw">New password</label>
<div class="row"><input id="pw" name="password" type="password" minlength="8" maxlength="128" required autocomplete="new-password"><button type="button" class="ghost" id="toggle" aria-controls="pw">Show</button></div>
<div class="meter" aria-hidden="true"><i id="bar"></i></div><p class="hint" id="strength">At least 8 characters, with a letter and a number.</p>
<label for="pw2">Confirm new password</label>
<input id="pw2" name="confirm" type="password" minlength="8" maxlength="128" required autocomplete="new-password">
<p class="hint" id="match" role="status"></p>
<button type="submit" id="submit">Set new password</button>
</form></div>
<script nonce="${nonce}">
(function(){var pw=document.getElementById('pw'),pw2=document.getElementById('pw2'),bar=document.getElementById('bar'),st=document.getElementById('strength'),m=document.getElementById('match'),t=document.getElementById('toggle');
function score(p){var s=0;if(p.length>=8)s++;if(p.length>=12)s++;if(/[a-z]/.test(p)&&/[A-Z]/.test(p))s++;if(/\\d/.test(p))s++;if(/[^A-Za-z0-9]/.test(p))s++;return s;}
function upd(){var s=score(pw.value),w=['0%','20%','40%','60%','80%','100%'],c=['#B42318','#B42318','#B54708','#B54708','#067647','#067647'],l=['Too short','Weak','Fair','Fair','Strong','Very strong'];bar.style.width=w[s];bar.style.background=c[s];st.textContent=pw.value?('Strength: '+l[s]):'At least 8 characters, with a letter and a number.';chk();}
function chk(){m.textContent=pw2.value?(pw.value===pw2.value?'Passwords match.':'Passwords do not match.'):'';}
pw.addEventListener('input',upd);pw2.addEventListener('input',chk);
t.addEventListener('click',function(){var show=pw.type==='password';pw.type=show?'text':'password';pw2.type=pw.type;t.textContent=show?'Hide':'Show';});
document.querySelector('form').addEventListener('submit',function(e){if(pw.value!==pw2.value){e.preventDefault();chk();pw2.focus();}else{document.getElementById('submit').disabled=true;}});})();
</script>`;

const deadLink = (state) => `<h1>Link ${state === 'expired' ? 'expired' : 'not valid'}</h1><div class="card"><p class="err">${
  state === 'expired' ? 'This reset link has expired (links last 15 minutes).' : 'This reset link has already been used, replaced by a newer one, or is not valid.'}</p>
<p>Open the app, tap “Forgot password” and request a new link.</p></div>`;

pages.get('/reset-password', limit({ name: 'reset-page', windowMs: 60000, max: 30 }), async (req, res, next) => {
  try {
    const token = str(req.query.token, 100);
    const state = await tokenState(token);
    if (state !== 'ok') return page(res, 'Reset password', deadLink(state), { status: 400 });
    const nonce = crypto.randomBytes(16).toString('base64');
    page(res, 'Reset password', resetForm(token, nonce), { nonce });
  } catch (e) { next(e); }
});

pages.post('/reset-password', limit({ name: 'reset-post', windowMs: 10 * 60000, max: 30 }), express.urlencoded({ extended: false, limit: '4kb' }), async (req, res, next) => {
  try {
    const token = str(req.body?.token, 100);
    if (req.body?.password !== req.body?.confirm) {
      const nonce = crypto.randomBytes(16).toString('base64');
      return page(res, 'Reset password', resetForm(token, nonce, 'The passwords do not match.'), { nonce, status: 400 });
    }
    const err = await resetWithToken(token, req.body?.password, meta(req));
    if (err) {
      const state = await tokenState(token);
      if (state !== 'ok') return page(res, 'Reset password', deadLink(state), { status: 400 });
      const nonce = crypto.randomBytes(16).toString('base64');
      return page(res, 'Reset password', resetForm(token, nonce, err), { nonce, status: 400 });
    }
    page(res, 'Password changed', `<h1>Password changed</h1><div class="card"><p class="ok">Your password has been changed. You have been signed out on all devices.</p><p>Open the app and log in with your new password.</p></div>`);
  } catch (e) { next(e); }
});

/* ---------- Referral link ---------- */
pages.get('/r/:code', limit({ name: 'ref-page', windowMs: 60000, max: 60 }), async (req, res, next) => {
  try {
    if (!config.referralCodesEnabled) {
      return page(res, 'Referral', `<h1>Join ${esc(config.collegeName)}</h1><div class="card"><p>Referral links are no longer used. Register in the student app; if a student referred you, they have already sent your details to the college.</p></div>`, { status: 410 });
    }
    const code = str(req.params.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const { rows } = await withContext('auth', null, (q) => q(
      "select 1 from users where referral_code = $1 and role = 'student' and status = 'active' and not is_demo", [code]));
    if (!rows.length) return page(res, 'Referral', `<h1>Referral link not found</h1><div class="card"><p>This referral link is not valid. You can still register in the app.</p></div>`, { status: 404 });
    const download = process.env.APP_DOWNLOAD_URL;
    page(res, 'You have been referred', `<h1>Join ${esc(config.collegeName)}</h1><div class="card">
<p>A student has invited you to apply. Use this referral code when you register:</p>
<p class="code">${esc(code)}</p>
<p>Install the student app, tap “New student? Register”, and enter the code in the “Referral code” box.</p>
${download ? `<p><a href="${esc(download)}">Download the student app</a></p>` : ''}
<p class="hint">Courses: DMLT, OTAT, DMIT and DDT. Contact the admissions office with any questions.</p></div>`);
  } catch (e) { next(e); }
});
