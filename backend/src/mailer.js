// Email through the owner's own SMTP account (Gmail/Google Workspace app
// password, Zoho, Microsoft 365, or any SMTP provider the owner already uses).
// Nothing is ever reported as sent unless the SMTP server accepted it.
import nodemailer from 'nodemailer';
import { config, smtpConfigured } from './config.js';

let transport = null;
export function getTransport() {
  if (!smtpConfigured()) return null;
  if (!transport) {
    transport = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
      pool: true,
      maxConnections: 2,
      maxMessages: 100,
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
      requireTLS: !config.smtp.secure && config.smtp.port === 587
    });
  }
  return transport;
}

/** Checks the SMTP login without sending anything. */
export async function verifySmtp() {
  const t = getTransport();
  if (!t) return { ok: false, reason: 'SMTP is not configured' };
  try {
    await t.verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message.replace(/pass(word)?[^,]*/gi, 'password ***') };
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function layout(title, paragraphs, button) {
  const text = [title, '', ...paragraphs, ...(button ? ['', `${button.label}: ${button.url}`] : []), '', `${config.collegeName}`].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#F6F5F1;font-family:Arial,Helvetica,sans-serif;color:#1F2A2A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table role="presentation" width="100%" style="max-width:520px;background:#fff;border:1px solid #E3E0D8;border-radius:12px" cellpadding="0" cellspacing="0">
<tr><td style="padding:24px 28px">
<p style="margin:0 0 4px;color:#E07A2E;font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">${esc(config.collegeName)}</p>
<h1 style="margin:0 0 16px;font-size:20px;color:#0B3F44">${esc(title)}</h1>
${paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:22px">${esc(p)}</p>`).join('')}
${button ? `<p style="margin:20px 0"><a href="${esc(button.url)}" style="background:#0F5C63;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px;font-weight:bold;display:inline-block">${esc(button.label)}</a></p>
<p style="margin:0;font-size:12px;color:#5B6B6B">If the button does not work, copy this link: ${esc(button.url)}</p>` : ''}
</td></tr></table>
<p style="font-size:12px;color:#5B6B6B">You get this email because of your account on the ${esc(config.appName)}.</p>
</td></tr></table></body></html>`;
  return { text, html };
}

const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

/** Every email the platform sends. `d` holds the template data. */
export const templates = {
  verify_email: (d) => ({ subject: 'Confirm your email address', ...layout('Confirm your email address', [
    `Hello ${first(d.name)},`,
    'Please confirm this email address for your student portal account. The link works once and expires in 24 hours.'
  ], { label: 'Confirm email', url: d.url }) }),

  welcome: (d) => ({ subject: `Welcome to ${config.collegeName}`, ...layout('Your registration is complete', [
    `Hello ${first(d.name)},`,
    `Your student ID is ${d.studentId}. Your referral code is ${d.referralCode}: share it with friends who want to study with us.`,
    'Please confirm your email address with the separate email we have sent.'
  ]) }),

  password_reset: (d) => ({ subject: 'Reset your password', ...layout('Reset your password', [
    `Hello ${first(d.name)},`,
    'We received a request to reset your password. The link works once and expires in 15 minutes.',
    'If you did not ask for this, ignore this email; your password stays the same.'
  ], { label: 'Choose a new password', url: d.url }) }),

  password_changed: (d) => ({ subject: 'Your password was changed', ...layout('Your password was changed', [
    `Hello ${first(d.name)},`,
    `Your password was changed on ${d.when}. You have been signed out on all devices.`,
    'If this was not you, reset your password now and contact the college office.'
  ]) }),

  suspicious_login: (d) => ({ subject: 'New sign-in to your account', ...layout('New sign-in to your account', [
    `Hello ${first(d.name)},`,
    `Your account was signed in from a new device or network on ${d.when}${d.device ? ` (${d.device})` : ''}.`,
    'If this was you, no action is needed. If not, reset your password now.'
  ]) }),

  referral_registered: (d) => ({ subject: 'Your referral has registered', ...layout('Your friend has registered', [
    `Hello ${first(d.name)},`,
    `${first(d.friendName)} registered with your referral. The admissions team will review it and let you know.`
  ]) }),

  referral_approved: (d) => ({ subject: 'Referral approved', ...layout('Your referral was approved', [
    `Hello ${first(d.name)},`,
    `Your referral of ${first(d.friendName)} has been approved. Thank you for recommending ${config.collegeName}.`
  ]) }),

  referral_rejected: (d) => ({ subject: 'Referral update', ...layout('Your referral was not approved', [
    `Hello ${first(d.name)},`,
    `Your referral of ${first(d.friendName)} was not approved.${d.reason ? ` Reason: ${d.reason}` : ''}`,
    'Please contact the admissions office if you have questions.'
  ]) }),

  admin_registrations: (d) => ({ subject: `${d.count} new student registration${d.count === 1 ? '' : 's'}`, ...layout('New student registrations', [
    `${d.count} student${d.count === 1 ? '' : 's'} registered in the last period (${d.referred} through a referral).`,
    'Open the admin console to review them. Contact details are not included in this email.'
  ]) }),

  owner_invite: (d) => ({ subject: `Your ${config.collegeName} management account`, ...layout('Set up your management account', [
    `Hello ${first(d.name)},`,
    `An owner account has been created for you on the ${config.appName}. It gives you the owner dashboard, both referral tables and the final referral report.`,
    `Choose your own private password with the button below. The link works once and expires in ${d.hours} hours. Nobody else knows your password.`
  ], { label: 'Choose my password', url: d.url }) }),

  admin_alert: (d) => ({ subject: `[${d.severity}] ${d.kind}`, ...layout('System alert', [d.message, `Raised at ${d.when}.`]) })
};

export async function sendTemplate(template, to, data) {
  const t = getTransport();
  if (!t) {
    const err = new Error('SMTP is not configured');
    err.code = 'SMTP_NOT_CONFIGURED';
    throw err;
  }
  const build = templates[template];
  if (!build) throw new Error(`Unknown email template ${template}`);
  const msg = build(data || {});
  const info = await t.sendMail({
    from: config.smtp.from,
    replyTo: config.smtp.replyTo || undefined,
    to,
    subject: msg.subject,
    text: msg.text,
    html: msg.html
  });
  if (!info.accepted || info.accepted.length === 0) throw new Error(`SMTP server did not accept the message: ${info.response || 'no response'}`);
  return info.messageId;
}
