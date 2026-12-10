/**
 * Automated transactional email service for TREVORI.
 *
 * Supports two server-side delivery providers configured through environment variables:
 *   1. Resend REST API: RESEND_API_KEY (+ optional EMAIL_FROM)
 *   2. SMTP (Gmail App Password, Zoho, Brevo, SES, etc.) via nodemailer:
 *      - Explicit: SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS (+ EMAIL_FROM)
 *      - Gmail shorthand: GMAIL_USER, GMAIL_APP_PASSWORD (+ optional EMAIL_FROM)
 *
 * Secrets stay strictly server-side (never prefix with VITE_).
 */
import nodemailer from 'nodemailer';

export class MailNotConfiguredError extends Error {
  constructor(
    message = 'Automated email delivery is not configured on the server yet. Add GMAIL_USER and GMAIL_APP_PASSWORD (or SMTP_HOST/SMTP_USER/SMTP_PASS, or RESEND_API_KEY) to your server environment.'
  ) {
    super(message);
    this.name = 'MailNotConfiguredError';
    this.status = 503;
    this.code = 'MAIL_NOT_CONFIGURED';
  }
}

export class MailDeliveryError extends Error {
  constructor(message = 'Unable to deliver the verification OTP email right now. Please try again shortly.') {
    super(message);
    this.name = 'MailDeliveryError';
    this.status = 502;
    this.code = 'MAIL_DELIVERY_FAILED';
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getMailConfig() {
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailAppPassword = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');

  const smtpUser = (process.env.SMTP_USER || gmailUser || '').trim();
  const smtpPass = (process.env.SMTP_PASS || gmailAppPassword || '').trim();
  const smtpHost = (process.env.SMTP_HOST || (gmailUser && gmailAppPassword ? 'smtp.gmail.com' : '')).trim();
  const smtpPort = Number(process.env.SMTP_PORT || (smtpHost === 'smtp.gmail.com' ? 465 : 587));
  const smtpSecure =
    process.env.SMTP_SECURE !== undefined
      ? process.env.SMTP_SECURE === 'true'
      : smtpPort === 465;

  const defaultFrom = smtpUser
    ? `TREVORI Atelier <${smtpUser}>`
    : 'TREVORI Atelier <onboarding@resend.dev>';
  const emailFrom = (process.env.EMAIL_FROM || defaultFrom).trim();

  return {
    provider: resendApiKey ? 'resend' : smtpHost && smtpUser && smtpPass ? 'smtp' : null,
    resendApiKey,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPass,
    emailFrom,
  };
}

export function isMailerConfigured() {
  return Boolean(getMailConfig().provider);
}

let cachedTransporter = null;
let cachedTransportKey = '';

function getSmtpTransporter(config) {
  const transportKey = `${config.smtpHost}:${config.smtpPort}:${config.smtpSecure}:${config.smtpUser}`;
  if (!cachedTransporter || cachedTransportKey !== transportKey) {
    cachedTransporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPass,
      },
    });
    cachedTransportKey = transportKey;
  }
  return cachedTransporter;
}

function buildOtpEmailContent({ recipientName, toEmail, otp, expiresMinutes }) {
  const displayName = escapeHtml(recipientName || 'Atelier Member');
  const safeEmail = escapeHtml(toEmail);
  const safeOtp = escapeHtml(otp);
  // Deliberately excludes the OTP so the code never appears in push/lock-screen
  // notification previews. The code lives only in the body.
  const subject = 'TREVORI Atelier — Reset your password';

  const text = [
    `Hello ${recipientName || 'Atelier Member'},`,
    '',
    'We received a request to reset the password for your registered TREVORI Atelier account.',
    '',
    `Your 6-digit verification OTP: ${otp}`,
    '',
    `This code expires in ${expiresMinutes} minutes and can only be used once.`,
    'If you did not request this password reset, you can safely ignore this email.',
    '',
    'TREVORI Atelier Concierge',
    'trevorishopping@gmail.com',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TREVORI Password Reset OTP</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F1EA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#171717;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F1EA;padding:36px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#FFFFFF;border:1px solid #DDD8CE;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px;text-align:center;border-bottom:1px solid #EFECE6;">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:24px;letter-spacing:0.28em;color:#171717;font-weight:500;">TREVORI</div>
              <div style="font-size:10px;letter-spacing:0.22em;text-transform:uppercase;color:#706B64;margin-top:6px;">Atelier Security Verification</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h1 style="margin:0 0 12px;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:400;color:#171717;">Reset Your Password</h1>
              <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#525252;">
                Hello ${displayName},<br/><br/>
                Enter the 6-digit verification code below on the TREVORI password reset page for <strong style="color:#171717;">${safeEmail}</strong>.
              </p>
              <div style="margin:24px 0;padding:20px;background-color:#F7F5F0;border:1px solid #DDD8CE;border-radius:12px;text-align:center;">
                <div style="font-size:10px;letter-spacing:0.2em;text-transform:uppercase;color:#706B64;margin-bottom:8px;">One-Time Verification Code</div>
                <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:0.32em;color:#171717;padding-left:0.32em;">${safeOtp}</div>
              </div>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#525252;">
                This code expires in <strong>${expiresMinutes} minutes</strong> and was sent exclusively to your registered member email address. Never share this OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#737373;">
                If you did not request a password reset, you can safely disregard this message—your account password remains unchanged.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px;background-color:#FAF9F6;border-top:1px solid #EFECE6;text-align:center;font-size:11px;color:#706B64;">
              TREVORI Atelier Concierge &bull; Need help? Contact <a href="mailto:trevorishopping@gmail.com" style="color:#171717;">trevorishopping@gmail.com</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

async function sendViaResend(config, { toEmail, subject, text, html }) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.emailFrom,
      to: [toEmail],
      subject,
      text,
      html,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.error('[mailer] Resend API error:', response.status, errText);
    throw new MailDeliveryError();
  }
}

async function sendViaSmtp(config, { toEmail, subject, text, html }) {
  try {
    const transporter = getSmtpTransporter(config);
    await transporter.sendMail({
      from: config.emailFrom,
      to: toEmail,
      subject,
      text,
      html,
    });
  } catch (err) {
    console.error('[mailer] SMTP delivery failed:', err?.message || err);
    throw new MailDeliveryError();
  }
}

/**
 * Dispatches an automated password reset OTP email strictly to the registered email address.
 */
export async function sendPasswordResetOtpEmail({
  toEmail,
  recipientName,
  otp,
  expiresMinutes = 10,
}) {
  const config = getMailConfig();
  if (!config.provider) {
    throw new MailNotConfiguredError();
  }

  const content = buildOtpEmailContent({ recipientName, toEmail, otp, expiresMinutes });

  if (config.provider === 'resend') {
    await sendViaResend(config, { toEmail, ...content });
    return { provider: 'resend' };
  }

  await sendViaSmtp(config, { toEmail, ...content });
  return { provider: 'smtp' };
}
