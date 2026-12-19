/**
 * TREVORI API router.
 *
 * One implementation shared by the Vite dev middleware, the standalone Node
 * server, and the Vercel serverless functions in /api. Keeping the logic in a
 * single place means local development and production behave identically.
 */
import crypto from 'node:crypto';
import { readRawWebhookBody } from './rawWebhookBody.mjs';
import { handlePreviewDatabaseDiagnostic } from './previewDatabaseDiagnostic.mjs';
import { DatabaseNotConfiguredError, getPool, isDatabaseConfigured, query } from './db.mjs';
import { assertPaymentSchemaReady } from './paymentSchema.mjs';
import {
  AuthError,
  assertPasswordStrength,
  assertSameOrigin,
  buildClearSessionCookie,
  buildSessionCookie,
  createSession,
  deleteExpiredSessions,
  deleteOtherUserSessions,
  deleteSession,
  generateNumericOtp,
  getClientIp,
  getSession,
  hashOtp,
  hashPassword,
  isAdminConfigured,
  isAdminEmail,
  isValidEmail,
  normalizeEmail,
  publicUserFromRow,
  rateLimit,
  requireAdmin,
  requireCustomer,
  sessionToProfile,
  verifyAdminPassword,
  verifyOtpHash,
  verifyPassword,
} from './auth.mjs';
import {
  MailNotConfiguredError,
  isMailerConfigured,
  sendPasswordResetOtpEmail,
} from './mailer.mjs';
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayPublicKeyId,
  getRazorpayWebhookSecret,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from './razorpay.mjs';
import { computeVerifiedCartTotals, matchesExpectedOrderTotal } from './pricing.mjs';
import {
  confirmCapturedPayment,
  handoffCapturedPayment,
  shouldAutoSubmitSupplier,
  markCapturedPaymentOnce,
  orderTotalPaise,
  processRazorpayWebhookEvent,
} from './paymentFlow.mjs';
import { createBackup, exportStoreData, listBackups } from './backup.mjs';
import {
  PrintroveApiError,
  PrintroveConfigError,
  cancelPrintroveOrder,
  checkPrintroveServiceability,
  createPrintroveProductFromDesign,
  fetchPrintroveDesigns,
  fetchPrintroveStoreProducts,
  getAdminPrintroveDesigns,
  getAdminPrintroveProducts,
  getPrintroveAccountOverview,
  getPrintroveCatalogProductDetail,
  getPrintroveCatalogTree,
  getPrintroveSettings,
  getPrintroveSyncLogs,
  handlePrintroveWebhook,
  lookupPrintrovePincode,
  refreshSinglePrintroveProduct,
  resolvePrintroveLineItem,
  submitOrderToPrintrove,
  syncAllActivePrintroveOrders,
  syncOrderStatusFromPrintrove,
  syncOrdersTrackingIfStale,
  syncPrintroveCatalogToDb,
  syncPrintroveProductsToShopify,
  testPrintroveConnection,
  updatePrintroveLibraryProduct,
  updatePrintroveSettings,
  updateTrevoriProductSettings,
  uploadPrintroveDesign,
} from './printrove.mjs';
import {
  ShopifyConfigError,
  ShopifyRequestError,
  createShopifyCheckoutUrl,
  ingestShopifyOrderWebhook,
  pollShopifyPaidOrdersIntoDb,
  resolveShopifyCheckoutLine,
  shopifyGraphql,
} from './shopify.mjs';
import {
  getLiveServerCatalog,
  handleFashionVision,
  handleStylistChat,
} from './aiAssistant.mjs';

const ORDER_STATUSES = [
  'pending',
  'paid',
  'processing',
  'quality_check',
  'dispatched',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'cancelled',
];

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB is plenty for JSON APIs.

/* ------------------------------------------------------------------ */
/* Request / response helpers                                          */
/* ------------------------------------------------------------------ */

function getUrl(req) {
  try {
    return new URL(req.url || '/', 'http://localhost');
  } catch {
    return new URL('/', 'http://localhost');
  }
}

function getPath(req) {
  return getUrl(req).pathname.replace(/\/+$/, '') || '/';
}

function setSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res, status, data) {
  setSecurityHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(status).json(data);
    return;
  }

  res.statusCode = status;
  res.end(JSON.stringify(data));
}

function appendCookie(res, cookie) {
  const existing = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  const previous = Array.isArray(existing) ? existing : existing ? [existing] : [];
  res.setHeader('Set-Cookie', [...previous, cookie]);
}

async function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
        throw new AuthError('Request payload is too large.', 413);
      }
      return req.body;
    }
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > maxBytes) {
        throw new AuthError('Request payload is too large.', 413);
      }
      return req.body.toString('utf8');
    }
    return JSON.stringify(req.body);
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new AuthError('Request payload is too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const text = (await readRawBody(req, maxBytes)).trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AuthError('Invalid JSON body.', 400);
  }
}

function cleanText(value, maxLength = 200) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function cleanName(value) {
  return cleanText(value, 120).replace(/\s+/g, ' ');
}

function isPositiveInteger(value, max = 1000) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= max;
}

function timingSafeStringEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function generateOrderId() {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const random = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `TRV-${date}-${random}`;
}

function joinedLabel() {
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date());
}

function userAgent(req) {
  return cleanText(req.headers?.['user-agent'], 400);
}

/* ------------------------------------------------------------------ */
/* Auth handlers                                                       */
/* ------------------------------------------------------------------ */

async function verifyGoogleUserInfo(accessToken) {
  const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    throw new AuthError('Google sign-in could not be verified. Please try again.', 401);
  }

  const profile = await response.json().catch(() => null);
  const email = normalizeEmail(profile?.email);
  const isEmailVerified =
    profile?.email_verified === true || profile?.email_verified === 'true';

  if (!email || !isValidEmail(email) || !isEmailVerified) {
    throw new AuthError('Google did not return a verified email address.', 401);
  }

  return {
    email,
    name: cleanName(profile?.name || email.split('@')[0]).toUpperCase(),
    picture: typeof profile?.picture === 'string' ? profile.picture.slice(0, 1000) : null,
  };
}

async function handleRegister(req, res) {
  const ip = getClientIp(req);
  await rateLimit(`register:ip:${ip}`, 10, 60 * 60);

  const body = await readJsonBody(req);
  const name = cleanName(body.name).toUpperCase();
  const email = normalizeEmail(body.email);
  const phone = cleanText(body.phone, 40);
  const password = typeof body.password === 'string' ? body.password : '';
  const googleAccessToken = cleanText(body.googleAccessToken, 4096);

  if (name.length < 2) throw new AuthError('Please enter your full name.');
  if (!isValidEmail(email)) throw new AuthError('Please provide a valid email address.');
  if (phone.replace(/\D/g, '').length < 7) {
    throw new AuthError('Please provide a valid phone number (at least 7 digits).');
  }
  assertPasswordStrength(password);

  const existing = await query('SELECT * FROM users WHERE email = $1', [email]);
  if (existing.rows.length) {
    const existingUser = existing.rows[0];
    if (existingUser.password_hash) {
      throw new AuthError(
        'An Atelier account with this email is already registered. Please sign in to continue.',
        409,
        'ACCOUNT_EXISTS'
      );
    }

    // Account exists from a prior Google sign-in without a password.
    // Require either the active authenticated Google session or a fresh verified Google token.
    const currentSession = await getSession(req).catch(() => null);
    const isOwnedByActiveSession = Boolean(
      currentSession &&
      currentSession.role === 'customer' &&
      currentSession.user_id === existingUser.id
    );

    let verifiedPicture = null;
    let isOwnedByGoogleToken = false;

    if (googleAccessToken) {
      const profile = await verifyGoogleUserInfo(googleAccessToken);
      if (profile.email !== email) {
        throw new AuthError(
          'The Google account you verified does not match the email address entered.',
          403
        );
      }
      verifiedPicture = profile.picture;
      isOwnedByGoogleToken = true;
    }

    if (!isOwnedByActiveSession && !isOwnedByGoogleToken) {
      throw new AuthError(
        'This email is connected from a previous Google sign-in. Confirm with Google once below to set your password and finish creating your account.',
        409,
        'GOOGLE_VERIFY_TO_SET_PASSWORD'
      );
    }

    const passwordHash = await hashPassword(password);
    const { rows: updatedRows } = await query(
      `UPDATE users
       SET name = $2,
           phone = COALESCE(NULLIF($3, ''), phone),
           password_hash = $4,
           picture = COALESCE($5, picture)
       WHERE id = $1
       RETURNING *`,
      [existingUser.id, name, phone, passwordHash, verifiedPicture]
    );

    const updatedUser = updatedRows[0];
    const session = await createSession({
      userId: updatedUser.id,
      role: 'customer',
      email: updatedUser.email,
      ip,
      userAgent: userAgent(req),
    });

    appendCookie(res, buildSessionCookie(session.token, session.expiresAt, req));
    sendJson(res, 201, { user: publicUserFromRow(updatedUser) });
    return;
  }

  const passwordHash = await hashPassword(password);
  const id = `usr_${crypto.randomUUID()}`;

  let rows;
  try {
    ({ rows } = await query(
      `INSERT INTO users (id, name, email, phone, password_hash, tier, credits_inr, points,
                          auth_provider, joined_label)
       VALUES ($1, $2, $3, $4, $5, 'Noir Member', 1500, 4800, 'email', $6)
       RETURNING *`,
      [id, name, email, phone, passwordHash, joinedLabel()]
    ));
  } catch (err) {
    if (err?.code === '23505') {
      throw new AuthError(
        'An Atelier account with this email is already registered. Please sign in to continue.',
        409,
        'ACCOUNT_EXISTS'
      );
    }
    throw err;
  }

  const session = await createSession({
    userId: id,
    role: 'customer',
    email,
    ip,
    userAgent: userAgent(req),
  });

  appendCookie(res, buildSessionCookie(session.token, session.expiresAt, req));
  sendJson(res, 201, { user: publicUserFromRow(rows[0]) });
}

async function handleLogin(req, res) {
  const ip = getClientIp(req);
  await rateLimit(`login:ip:${ip}`, 20, 15 * 60);

  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email || body.identifier);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!isValidEmail(email) || !password) {
    throw new AuthError('Please enter both your email address and password.', 400);
  }

  await rateLimit(`login:email:${email}`, 10, 15 * 60);

  const { rows } = await query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];

  // Always run the hash comparison so unknown emails do not answer faster.
  let ok = false;
  if (user?.password_hash) {
    ok = await verifyPassword(password, user.password_hash);
  } else {
    await hashPassword(password);
  }

  if (!ok || !user) {
    throw new AuthError(
      "We couldn't verify that email and password combination. Please double-check your details, or continue with Google below.",
      401
    );
  }

  await deleteExpiredSessions();

  const session = await createSession({
    userId: user.id,
    role: 'customer',
    email: user.email,
    ip,
    userAgent: userAgent(req),
  });

  appendCookie(res, buildSessionCookie(session.token, session.expiresAt, req));
  sendJson(res, 200, { user: publicUserFromRow(user) });
}

async function handleGoogleLogin(req, res) {
  const ip = getClientIp(req);
  await rateLimit(`google:ip:${ip}`, 20, 15 * 60);

  const body = await readJsonBody(req);
  const accessToken = cleanText(body.accessToken, 4096);
  if (!accessToken) throw new AuthError('Google access token is required.', 400);

  const { email, name, picture } = await verifyGoogleUserInfo(accessToken);
  const id = `usr_${crypto.randomUUID()}`;

  const { rows } = await query(
    `INSERT INTO users (id, name, email, phone, password_hash, tier, credits_inr, points,
                        auth_provider, picture, joined_label)
     VALUES ($1, $2, $3, '', NULL, 'Noir Member', 1500, 4800, 'google', $4, $5)
     ON CONFLICT (email) DO UPDATE SET
       picture = COALESCE(EXCLUDED.picture, users.picture),
       name = CASE WHEN users.name = '' THEN EXCLUDED.name ELSE users.name END
     RETURNING *`,
    [id, name, email, picture, joinedLabel()]
  );

  const user = rows[0];
  const session = await createSession({
    userId: user.id,
    role: 'customer',
    email: user.email,
    ip,
    userAgent: userAgent(req),
  });

  appendCookie(res, buildSessionCookie(session.token, session.expiresAt, req));
  sendJson(res, 200, { user: publicUserFromRow(user) });
}

async function handleLogout(req, res) {
  const session = await getSession(req).catch((err) => {
    if (err instanceof DatabaseNotConfiguredError) return null;
    throw err;
  });

  if (session?.session_id) await deleteSession(session.session_id);

  appendCookie(res, buildClearSessionCookie(req));
  sendJson(res, 200, { ok: true });
}

async function handleMe(req, res) {
  let session = null;
  try {
    session = await getSession(req);
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) throw err;
  }

  const profile = session && session.role === 'customer' ? sessionToProfile(session) : null;
  sendJson(res, 200, { user: profile });
}

async function handleProfileUpdate(req, res) {
  const session = await requireCustomer(req);
  const body = await readJsonBody(req);

  const name = cleanName(body.name);
  const phone = cleanText(body.phone, 40);

  if (name.length < 2) throw new AuthError('Please enter your full name.');
  if (phone && phone.replace(/\D/g, '').length < 7) {
    throw new AuthError('Please provide a valid phone number.');
  }

  const { rows } = await query(
    `UPDATE users SET name = $2, phone = COALESCE(NULLIF($3, ''), phone)
     WHERE id = $1 RETURNING *`,
    [session.user_id, name.toUpperCase(), phone]
  );

  sendJson(res, 200, { user: publicUserFromRow(rows[0]) });
}

async function handlePasswordChange(req, res) {
  const session = await requireCustomer(req);
  const body = await readJsonBody(req);
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  assertPasswordStrength(newPassword);

  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [session.user_id]);
  const storedHash = rows[0]?.password_hash;

  // Accounts created via Google have no password yet; authenticated session holders can set one.
  if (storedHash) {
    if (!currentPassword) throw new AuthError('Enter your current password.');
    if (!(await verifyPassword(currentPassword, storedHash))) {
      throw new AuthError('Your current password is incorrect.', 401);
    }
  }

  const passwordHash = await hashPassword(newPassword);
  await query('UPDATE users SET password_hash = $2 WHERE id = $1', [session.user_id, passwordHash]);
  await deleteOtherUserSessions(session.user_id, session.session_id);

  sendJson(res, 200, { ok: true, hasPassword: true });
}

const OTP_EXPIRY_MINUTES = 10;
const OTP_RESEND_COOLDOWN_SECONDS = 45;
const OTP_MAX_ATTEMPTS = 5;
// Deliberately generic so responses never reveal whether an email is registered.
const GENERIC_FORGOT_MESSAGE =
  'If an account exists for this email, a 6-digit verification code has been sent. The code expires in 10 minutes. If you requested a code recently, please use the most recent one.';

async function handleForgotPassword(req, res) {
  const ip = getClientIp(req);
  await rateLimit(`otp:ip:${ip}`, 10, 15 * 60);

  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email || body.identifier);

  if (!isValidEmail(email)) {
    throw new AuthError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
  }

  // Applies to known and unknown emails alike, so it cannot be used to probe accounts.
  await rateLimit(`otp:email:${email}`, 5, 15 * 60);

  // Check provider availability before looking up the account so configuration
  // errors are reported identically for known and unknown emails.
  if (!isMailerConfigured()) {
    throw new MailNotConfiguredError();
  }

  const respondGeneric = () =>
    sendJson(res, 200, {
      ok: true,
      email,
      expiresInMinutes: OTP_EXPIRY_MINUTES,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: GENERIC_FORGOT_MESSAGE,
    });

  const { rows: userRows } = await query(
    'SELECT id, name, email FROM users WHERE lower(email) = lower($1) LIMIT 1',
    [email]
  );
  const registeredUser = userRows[0];

  // Unknown email: return the exact same generic response and send nothing.
  if (!registeredUser) {
    respondGeneric();
    return;
  }

  // Cooldown between consecutive OTP dispatches for the same account. The generic
  // response is still returned so callers cannot distinguish this case.
  const { rows: recentRows } = await query(
    `SELECT created_at
     FROM password_reset_otps
     WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()
     ORDER BY created_at DESC
     LIMIT 1`,
    [registeredUser.id]
  );
  if (recentRows[0]?.created_at) {
    const elapsedSec = Math.floor((Date.now() - new Date(recentRows[0].created_at).getTime()) / 1000);
    if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
      respondGeneric();
      return;
    }
  }

  const otp = generateNumericOtp(6);
  const otpHash = hashOtp(otp);
  const otpId = `otp_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

  // Invalidate any previous unused code and issue the new one atomically so two
  // concurrent requests cannot leave two active codes for the same account.
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Serialise issuance per account so concurrent requests cannot leave two
    // active codes: the later request always invalidates the earlier one.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [registeredUser.id]);
    await client.query('DELETE FROM password_reset_otps WHERE expires_at < now() - interval \'1 day\'');
    await client.query(
      'UPDATE password_reset_otps SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
      [registeredUser.id]
    );
    await client.query(
      `INSERT INTO password_reset_otps (id, user_id, email, otp_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [otpId, registeredUser.id, registeredUser.email, otpHash, expiresAt]
    );
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  } finally {
    client.release();
  }

  try {
    // Recipient is strictly bound to registeredUser.email from PostgreSQL.
    await sendPasswordResetOtpEmail({
      toEmail: registeredUser.email,
      recipientName: registeredUser.name,
      otp,
      expiresMinutes: OTP_EXPIRY_MINUTES,
    });
  } catch (err) {
    // Remove un-delivered OTP so the customer is not left with a dead code.
    await query('DELETE FROM password_reset_otps WHERE id = $1', [otpId]).catch(() => {});
    // Never surface delivery failures: a 502 for known accounts (e.g. the test
    // sender rejecting a non-owner recipient) but 200 for unknown ones would
    // reveal which emails are registered. Log server-side only.
    console.error(
      '[auth] Password reset OTP delivery failed:',
      err?.code || err?.name || err?.message || 'unknown error'
    );
  }

  respondGeneric();
}

async function handleResetPassword(req, res) {
  const ip = getClientIp(req);
  await rateLimit(`reset:ip:${ip}`, 15, 15 * 60);

  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email || body.identifier);
  const otp = cleanText(body.otp, 12).replace(/\s+/g, '');
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  if (!isValidEmail(email)) {
    throw new AuthError('Please enter a valid registered email address.', 400, 'INVALID_EMAIL');
  }
  if (!/^\d{6}$/.test(otp)) {
    throw new AuthError('Please enter the 6-digit numeric OTP sent to your email.', 400, 'OTP_FORMAT_INVALID');
  }
  assertPasswordStrength(newPassword);

  await rateLimit(`reset:email:${email}`, 8, 15 * 60);

  const { rows: userRows } = await query(
    'SELECT id, email FROM users WHERE lower(email) = lower($1) LIMIT 1',
    [email]
  );
  const registeredUser = userRows[0];

  if (!registeredUser) {
    // Same generic message as an invalid/expired code so unknown emails are not revealed.
    throw new AuthError(
      'The verification code is invalid or has expired. Please request a new code.',
      400,
      'OTP_EXPIRED'
    );
  }

  const { rows: otpRows } = await query(
    `SELECT * FROM password_reset_otps
     WHERE user_id = $1 AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [registeredUser.id]
  );
  const activeOtp = otpRows[0];

  if (!activeOtp || new Date(activeOtp.expires_at).getTime() <= Date.now()) {
    throw new AuthError(
      'Your verification OTP is invalid or has expired. Please request a fresh OTP.',
      400,
      'OTP_EXPIRED'
    );
  }

  if (Number(activeOtp.attempts) >= OTP_MAX_ATTEMPTS) {
    await query('UPDATE password_reset_otps SET used_at = now() WHERE id = $1', [activeOtp.id]);
    throw new AuthError(
      'Too many incorrect OTP attempts. Please request a new OTP.',
      429,
      'OTP_LOCKED'
    );
  }

  if (!verifyOtpHash(otp, activeOtp.otp_hash)) {
    const nextAttempts = Number(activeOtp.attempts) + 1;
    if (nextAttempts >= OTP_MAX_ATTEMPTS) {
      await query(
        'UPDATE password_reset_otps SET attempts = $2, used_at = now() WHERE id = $1',
        [activeOtp.id, nextAttempts]
      );
      throw new AuthError(
        'Too many incorrect OTP attempts. This code has been locked—please request a new OTP.',
        429,
        'OTP_LOCKED'
      );
    }

    await query('UPDATE password_reset_otps SET attempts = $2 WHERE id = $1', [
      activeOtp.id,
      nextAttempts,
    ]);
    const remaining = OTP_MAX_ATTEMPTS - nextAttempts;
    throw new AuthError(
      `Incorrect OTP. Please double-check the 6-digit code sent to your email (${remaining} attempt${
        remaining === 1 ? '' : 's'
      } remaining).`,
      400,
      'OTP_INVALID'
    );
  }

  const passwordHash = await hashPassword(newPassword);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Consume the code atomically. A concurrent request using the same code will
    // fail this conditional update, so a code can only ever reset one password.
    const consumed = await client.query(
      'UPDATE password_reset_otps SET used_at = now() WHERE id = $1 AND used_at IS NULL',
      [activeOtp.id]
    );
    if (!consumed.rowCount) {
      throw new AuthError(
        'The verification code is invalid or has expired. Please request a new code.',
        400,
        'OTP_EXPIRED'
      );
    }
    await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
      registeredUser.id,
      passwordHash,
    ]);
    // Force a fresh sign-in everywhere after a password reset.
    await client.query('DELETE FROM sessions WHERE user_id = $1', [registeredUser.id]);
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  } finally {
    client.release();
  }

  sendJson(res, 200, {
    ok: true,
    email: registeredUser.email,
    message: 'Your password has been reset successfully. You can now log in with your new password.',
  });
}

/* ------------------------------------------------------------------ */
/* Customer orders                                                     */
/* ------------------------------------------------------------------ */

function mapOrderRow(row) {
  return {
    id: row.id,
    razorpayOrderId: row.razorpay_order_id,
    razorpayPaymentId: row.razorpay_payment_id,
    customerName: row.customer_name || '',
    customerEmail: row.customer_email || '',
    customerPhone: row.customer_phone || '',
    items: row.items || [],
    couponCode: row.coupon_code || '',
    subtotalINR: row.subtotal_inr || 0,
    discountINR: row.discount_inr || 0,
    shippingINR: row.shipping_inr || 0,
    totalINR: row.total_inr || 0,
    currency: row.currency || 'INR',
    status: row.status || 'pending',
    trackingNumber: row.tracking_number || '',
    shippingAddress: row.shipping_address || '',
    shippingDetails: row.shipping_details || {},
    adminNotes: row.admin_notes || '',
    printroveOrderId: row.printrove_order_id ? Number(row.printrove_order_id) : null,
    printroveOrderNumber: row.printrove_order_number || null,
    printroveReferenceNumber: row.printrove_reference_number || null,
    printroveStatus: row.printrove_status || null,
    printroveSubmissionStatus: row.printrove_submission_status || 'none',
    printroveCourier: row.printrove_courier || null,
    printroveTrackingUrl: row.printrove_tracking_url || null,
    printroveTrackingEvents: Array.isArray(row.printrove_tracking_events) ? row.printrove_tracking_events : [],
    printroveTimeline: Array.isArray(row.printrove_timeline) ? row.printrove_timeline : [],
    printroveErrorCode: row.printrove_error_code || null,
    printroveLastError: row.printrove_last_error || null,
    printroveSubmittedAt: row.printrove_submitted_at || null,
    printroveSyncedAt: row.printrove_synced_at || null,
    shopifyOrderId: row.shopify_order_id || null,
    shopifyOrderName: row.shopify_order_name || null,
    shopifySyncStatus: row.shopify_sync_status || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at,
  };
}

function sanitizeShippingDetails(body, fallbackCustomer = {}, session = null) {
  const raw =
    body.shippingDetails && typeof body.shippingDetails === 'object'
      ? body.shippingDetails
      : {};
  const customer = body.customer && typeof body.customer === 'object' ? body.customer : fallbackCustomer;

  const name = cleanName(raw.name || customer.name || session?.name || '');
  const email = normalizeEmail(raw.email || customer.email || session?.email || '');
  const phoneRaw = cleanText(raw.phone || customer.phone || session?.phone || '', 40);
  const address1 = cleanText(raw.address1 || body.shippingAddress || customer.address || '', 240);
  const address2 = cleanText(raw.address2 || '', 120);
  const city = cleanText(raw.city || '', 80);
  const state = cleanText(raw.state || '', 80);
  const pincode = cleanText(raw.pincode || '', 20).replace(/\s+/g, '');
  const country = cleanText(raw.country || 'India', 60) || 'India';

  const formattedAddress = [address1, address2, city, state, pincode, country]
    .filter(Boolean)
    .join(', ')
    .slice(0, 500);

  return {
    name,
    email,
    phone: phoneRaw,
    address1,
    address2,
    city,
    state,
    pincode,
    country,
    formattedAddress,
  };
}

function sanitizeLineItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new AuthError('Your shopping bag is empty.', 400);
  }
  if (items.length > 50) {
    throw new AuthError('Too many line items in this order.', 400);
  }

  return items.map((item) => {
    const quantity = Number(item?.quantity);
    const unitPriceINR = Math.round(Number(item?.unitPriceINR));

    if (!item?.productId || !item?.name) {
      throw new AuthError('A line item is missing its product information.', 400);
    }
    if (!isPositiveInteger(quantity, 20)) {
      throw new AuthError('A line item has an invalid quantity.', 400);
    }
    if (!Number.isFinite(unitPriceINR) || unitPriceINR < 0 || unitPriceINR > 1_000_000) {
      throw new AuthError('A line item has an invalid price.', 400);
    }

    return {
      productId: cleanText(item.productId, 120),
      selectedVariantId: item?.selectedVariantId ? cleanText(item.selectedVariantId, 120) : undefined,
      templateVariantId: Number.isInteger(Number(item?.templateVariantId)) && Number(item.templateVariantId) > 0
        ? Number(item.templateVariantId)
        : undefined,
      shopifyVariantId: item?.shopifyVariantId ? cleanText(item.shopifyVariantId, 120) : undefined,
      sku: item?.sku ? cleanText(item.sku, 200) : undefined,
      image: item?.image && typeof item.image === 'string' && item.image.startsWith('http') ? item.image : undefined,
      name: cleanText(item.name, 200),
      size: cleanText(item.size, 20),
      color: cleanText(item.color, 40),
      quantity,
      unitPriceINR,
      source: item?.source === 'printrove' || String(item.productId).startsWith('printrove-') ? 'printrove' : 'shopify',
    };
  });
}

async function resolveAuthoritativeLineItems(sanitizedItems, { req, readOnly = false } = {}) {
  const resolved = [];
  for (const item of sanitizedItems) {
    if (item.source === 'printrove') {
      const serverItem = await resolvePrintroveLineItem(item, { readOnly });
      if (!serverItem) {
        throw new AuthError(`"${item.name}" is currently unavailable or unpublished.`, 400);
      }
      if (!serverItem.available) {
        throw new AuthError(`"${serverItem.name}" (${serverItem.color} / ${serverItem.size}) is currently out of stock.`, 400);
      }
      resolved.push(serverItem);
      continue;
    }
    resolved.push(await resolveShopifyCheckoutLine(item, { req }));
  }
  return resolved;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => item === undefined ? 'null' : canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function decodeJsonValue(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function samePersistedCheckout(existing, { items, couponCode, totals, shippingDetails }) {
  return Number(existing.total_inr) === totals.totalINR &&
    existing.total_paise === orderTotalPaise(totals.totalINR) && existing.currency === 'INR' &&
    existing.payment_status === 'pending' && existing.lifecycle_state === 'PAYMENT_PENDING' &&
    existing.refund_status === 'none' && existing.refunded_paise === 0 &&
    existing.razorpay_payment_id === null && existing.paid_at === null &&
    (existing.coupon_code || null) === (couponCode || null) &&
    canonicalJson(decodeJsonValue(existing.items)) === canonicalJson(items) &&
    canonicalJson(decodeJsonValue(existing.shipping_details)) === canonicalJson(shippingDetails);
}

async function handleCreateOrder(req, res) {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Checkout is temporarily unavailable because order storage is not configured.');
  }
  const body = await readJsonBody(req);
  const sanitized = sanitizeLineItems(body.items);
  await assertPaymentSchemaReady(getPool(), {
    checkout: true, catalog: sanitized.some(item => item.source === 'printrove'),
  });
  const items = await resolveAuthoritativeLineItems(sanitized, { req, readOnly: true });
  const couponCode = cleanText(body.couponCode, 40).toUpperCase();
  const idempotencyKey = cleanText(
    body.idempotencyKey || req.headers?.['idempotency-key'] || '',
    120
  );

  const session = await getSession(req);
  const shipping = sanitizeShippingDetails(body, body.customer, session);
  const containsPrintrove = items.some(
    (item) => item.source === 'printrove' || String(item.productId || '').startsWith('printrove-')
  );

  // Printrove fulfillment requires complete shipping details before payment.
  if (containsPrintrove) {
    const phoneDigits = shipping.phone.replace(/\D/g, '');
    if (shipping.name.length < 3) {
      throw new AuthError('Please enter your full name (minimum 3 characters) for delivery.', 400);
    }
    if (phoneDigits.length < 10) {
      throw new AuthError('Please enter a valid 10-digit mobile number for courier updates.', 400);
    }
    if (shipping.address1.length < 5 || !shipping.city || !shipping.state) {
      throw new AuthError('Please complete your full street address, city, and state for delivery.', 400);
    }
    if (shipping.country.toLowerCase() === 'india' && !/^\d{6}$/.test(shipping.pincode)) {
      throw new AuthError('Please enter a valid 6-digit PIN code for delivery.', 400);
    }
  }

  const { coupon, totals } = computeVerifiedCartTotals(items, couponCode);
  if (!Number.isSafeInteger(totals.totalINR) || totals.totalINR <= 0 || !Number.isSafeInteger(totals.totalINR * 100)) {
    throw new AuthError('This order is not payable. Please review your bag.', 400);
  }
  const totalPaise = orderTotalPaise(totals.totalINR);
  if (!matchesExpectedOrderTotal(body.amountINR, totals.totalINR)) {
    throw new AuthError('The product price or final total changed. Please review your bag before paying.', 409);
  }
  const shippingRecord = {
    name: shipping.name, email: shipping.email, phone: shipping.phone,
    address1: shipping.address1, address2: shipping.address2, city: shipping.city,
    state: shipping.state, pincode: shipping.pincode, country: shipping.country,
  };

  // Persist an internal pending record before opening payment. This makes order
  // history durable before the customer can authorize a charge.
  const publicOrderId = generateOrderId();
  const customerId = session?.user_id ?? null;
  // A client-provided retry key cannot grant access to another account.
  const findReservation = async () => idempotencyKey ? (await query(
    `SELECT id, razorpay_order_id, total_inr, total_paise, currency, status, items, coupon_code,
            shipping_details, payment_status, lifecycle_state, refund_status, refunded_paise,
            razorpay_payment_id, paid_at
       FROM orders WHERE idempotency_key = $1 AND user_id IS NOT DISTINCT FROM $2 LIMIT 1`,
    [idempotencyKey, customerId]
  )).rows[0] : null;
  const existing = await findReservation();
  if (existing) {
    if (existing.status === 'pending' && existing.razorpay_order_id &&
      samePersistedCheckout(existing, { items, couponCode: coupon?.code || null, totals, shippingDetails: shippingRecord })) {
      sendJson(res, 200, {
        orderId: existing.razorpay_order_id,
        publicOrderId: existing.id,
        amount: existing.total_inr * 100,
        currency: existing.currency || 'INR',
        keyId: getRazorpayPublicKeyId(),
        reused: true,
      });
      return;
    }
    throw new AuthError('This checkout attempt has already been used. Start checkout again.', 409);
  }

  const persisted = await query(
    `INSERT INTO orders (
       id, user_id, customer_name, customer_email, customer_phone, items,
       coupon_code, subtotal_inr, discount_inr, shipping_inr, total_inr, total_paise,
       currency, status, payment_status, lifecycle_state, shipping_address, shipping_details, idempotency_key,
       printrove_submission_status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$16,'INR','pending','pending','PAYMENT_PENDING',$12,$13,$14,$15)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
    [publicOrderId, customerId, shipping.name, shipping.email, shipping.phone,
      JSON.stringify(items), coupon?.code || null, totals.subtotalINR, totals.discountINR,
      totals.shippingINR, totals.totalINR, shipping.formattedAddress,
      JSON.stringify(shippingRecord),
      idempotencyKey || null, containsPrintrove ? 'pending' : 'none', totalPaise]
  );

  if (!persisted.rows[0]) {
    const prior = await findReservation();
    if (prior?.status === 'pending' && prior.razorpay_order_id &&
      samePersistedCheckout(prior, { items, couponCode: coupon?.code || null, totals, shippingDetails: shippingRecord })) {
      sendJson(res, 200, { orderId: prior.razorpay_order_id, publicOrderId: prior.id,
        amount: prior.total_inr * 100, currency: prior.currency || 'INR',
        keyId: getRazorpayPublicKeyId(), reused: true });
      return;
    }
    throw new AuthError('Checkout could not be reserved. Please try again.', 409);
  }

  const notes = {
    ...(body.notes && typeof body.notes === 'object' ? body.notes : {}),
    publicOrderId,
    coupon: coupon?.code || '',
    itemCount: String(items.reduce((count, item) => count + item.quantity, 0)),
    subtotalINR: String(totals.subtotalINR),
    shippingINR: String(totals.shippingINR),
    hasPrintrove: containsPrintrove ? 'true' : 'false',
  };

  let razorpayOrder;
  try {
    razorpayOrder = await createRazorpayOrder({ amountINR: totals.totalINR, currency: 'INR', receipt: body.receipt, notes });
    if (typeof razorpayOrder.orderId !== 'string' || !razorpayOrder.orderId.trim() ||
        razorpayOrder.amount !== totalPaise || razorpayOrder.currency !== 'INR') {
      throw new AuthError('The payment provider returned an inconsistent order.', 502);
    }
    const updated = await query(
      `UPDATE orders SET razorpay_order_id = $2, updated_at = now()
       WHERE id = $1 AND status = 'pending' AND razorpay_order_id IS NULL RETURNING id`,
      [publicOrderId, razorpayOrder.orderId]
    );
    if (!updated.rows[0]) throw new Error('Pending order reservation could not be finalized.');
  } catch (error) {
    await query("UPDATE orders SET status = 'failed', updated_at = now() WHERE id = $1 AND status = 'pending'", [publicOrderId]).catch(() => {});
    throw error;
  }

  sendJson(res, 200, {
    orderId: razorpayOrder.orderId,
    publicOrderId,
    amount: razorpayOrder.amount,
    currency: razorpayOrder.currency,
    keyId: razorpayOrder.keyId,
  });
}

async function handleVerifyPayment(req, res) {
  const body = await readJsonBody(req);
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Payment was received, but order storage is unavailable. Support must reconcile this payment.');
  }
  await assertPaymentSchemaReady(getPool(), {
    checkout: true,
    handoff: shouldAutoSubmitSupplier({ orderStatus: 'paid' }),
  });
  const customerId = (await getSession(req))?.user_id ?? null;
  const confirmation = await confirmCapturedPayment({
    orderId: body.razorpay_order_id,
    paymentId: body.razorpay_payment_id,
    signature: body.razorpay_signature,
    verifySignature: verifyRazorpayPaymentSignature,
    fetchPayment: fetchRazorpayPayment,
    getOrder: async (orderId) => (await query(
      `SELECT id, total_inr, total_paise, currency, status, payment_status, refund_status, refunded_paise,
              paid_at, lifecycle_state, razorpay_payment_id, razorpay_order_id
       FROM orders WHERE razorpay_order_id = $1 AND user_id IS NOT DISTINCT FROM $2 LIMIT 1`,
      [orderId, customerId]
    )).rows[0] || null,
    markPaidOnce: (orderId, paymentId, amount, currency) => markCapturedPaymentOnce(getPool(), orderId, paymentId, amount, currency, customerId),
  });
  if (!confirmation.ok) throw new AuthError(confirmation.error, confirmation.status);
  const order = confirmation.order;
  if (confirmation.duplicate) {
    sendJson(res, 200, { verified: true, duplicate: true, orderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id, publicOrderId: order.id, printrove: null });
    return;
  }

  const publicOrderId = order.id;
  const printroveResult = await handoffCapturedPayment(confirmation, submitOrderToPrintrove);

  sendJson(res, 200, {
    verified: true,
    orderId: body.razorpay_order_id,
    paymentId: body.razorpay_payment_id,
    publicOrderId,
    printrove: printroveResult
      ? {
          submitted: Boolean(printroveResult.submitted),
          skipped: Boolean(printroveResult.skipped),
          printroveOrderId: printroveResult.printroveOrderId || null,
          printroveOrderNumber: printroveResult.printroveOrderNumber || null,
          status: printroveResult.printroveStatus || null,
          errorCode: printroveResult.errorCode || null,
        }
      : null,
  });
}

async function handleRazorpayWebhook(req, res) {
  const rawBody = await readRawWebhookBody(req, MAX_BODY_BYTES);
  const signature = String(req.headers?.['x-razorpay-signature'] || '');

  if (!getRazorpayWebhookSecret()) {
    const secretName = process.env.VERCEL_ENV === 'preview'
      ? 'PREVIEW_RAZORPAY_WEBHOOK_SECRET'
      : 'RAZORPAY_WEBHOOK_SECRET';
    throw new AuthError(`${secretName} is not configured.`, 503);
  }

  if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
    throw new AuthError('Invalid Razorpay webhook signature.', 401);
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
    if (!event || typeof event !== 'object' || Array.isArray(event) || typeof event.event !== 'string') throw new Error();
  } catch {
    throw new AuthError('Invalid Razorpay webhook payload.', 400);
  }
  const eventType = String(event?.event || '');
  const paymentEntity = event?.payload?.payment?.entity || {};
  const refundEntity = event?.payload?.refund?.entity || {};
  const orderEntity = event?.payload?.order?.entity || {};
  const razorpayOrderId = paymentEntity.order_id || orderEntity.id || '';
  const razorpayPaymentId = paymentEntity.id || '';
  const eventKey = `razorpay:${event?.account_id || 'acct'}:${eventType}:${razorpayOrderId}:${refundEntity.id || razorpayPaymentId || event?.created_at || ''}`;

  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Razorpay webhook cannot be acknowledged because event storage is unavailable.');
  }

  await assertPaymentSchemaReady(getPool(), {
    handoff: eventType === 'payment.captured' && shouldAutoSubmitSupplier({ orderStatus: 'paid' }),
  });
  const processed = await processRazorpayWebhookEvent({
    pool: getPool(),
    eventKey,
    eventType,
    eventPayload: event,
    payment: {
      orderId: razorpayOrderId,
      paymentId: razorpayPaymentId,
      status: paymentEntity.status,
      currency: paymentEntity.currency,
      amount: paymentEntity.amount,
      amountRefunded: paymentEntity.amount_refunded,
      refundStatus: paymentEntity.refund_status,
      refundPaymentId: refundEntity.payment_id,
      refundId: refundEntity.id,
      refundAmount: refundEntity.amount,
      refundCurrency: refundEntity.currency,
    },
  });
  if (processed.duplicate) {
    sendJson(res, 200, { ok: true, duplicate: true });
    return;
  }

  const printrove = await handoffCapturedPayment(processed, submitOrderToPrintrove);
  sendJson(res, 200, printrove
    ? { ok: true, orderId: processed.orderId, printrove: {
        submitted: Boolean(printrove.submitted), skipped: Boolean(printrove.skipped),
        reconciliationRequired: Boolean(printrove.reconciliationRequired),
      } }
    : { ok: true });
}

async function handlePrintroveWebhookRoute(req, res) {
  const rawBody = await readRawBody(req, MAX_BODY_BYTES);
  const signature = String(req.headers?.['x-printrove-signature'] || '');
  const result = await handlePrintroveWebhook({ rawBody, signature });
  sendJson(res, 200, { ok: true, ...result });
}

async function handleShopifyOrderWebhookRoute(req, res) {
  const rawBody = await readRawBody(req, MAX_BODY_BYTES);
  const hmacHeader = String(req.headers?.['x-shopify-hmac-sha256'] || '');
  const webhookId = String(req.headers?.['x-shopify-webhook-id'] || '');
  const result = await ingestShopifyOrderWebhook({ rawBody, hmacHeader, webhookId });

  sendJson(res, 200, { ok: true, ...result, printrove: null });
}

async function handleCartVerify(req, res) {
  const body = await readJsonBody(req);
  const sanitized = sanitizeLineItems(body?.items);
  const hasPrintrove = sanitized.some((item) => item.source === 'printrove');
  const useDbCatalog = hasPrintrove && isDatabaseConfigured();
  if (useDbCatalog) {
    await assertPaymentSchemaReady(getPool(), { catalog: true });
  }
  const items = await resolveAuthoritativeLineItems(sanitized, { req, readOnly: useDbCatalog });
  const couponCode = cleanText(body?.couponCode, 40).toUpperCase();
  const { coupon, totals } = computeVerifiedCartTotals(items, couponCode);

  let serviceableCouriers = null;
  const pincode = cleanText(body?.pincode, 10).replace(/\D/g, '');
  if (pincode && /^\d{6}$/.test(pincode)) {
    const totalWeightGrams = items.reduce(
      (sum, item) => sum + (Number(item.weightGrams || 350) * Number(item.quantity || 1)),
      0
    );
    serviceableCouriers = await checkPrintroveServiceability({
      country: cleanText(body?.country || 'India', 60) || 'India',
      pincode,
      weightGrams: Math.max(150, totalWeightGrams),
      cod: false,
    }).catch(() => null);
  }

  sendJson(res, 200, {
    ok: true,
    items,
    totals,
    coupon: coupon ? { code: coupon.code, discountType: coupon.type || 'percent' } : null,
    serviceableCouriers,
  });
}

async function handleListMyOrders(req, res) {
  const session = await requireCustomer(req);
  const search = cleanText(getUrl(req).searchParams.get('q'), 120);

  const params = [session.user_id];
  let filter = 'user_id = $1';

  if (search) {
    params.push(`%${search}%`);
    filter += ` AND (id ILIKE $2 OR razorpay_payment_id ILIKE $2 OR printrove_order_number ILIKE $2)`;
  }

  const { rows } = await query(
    `SELECT * FROM orders WHERE ${filter} ORDER BY created_at DESC LIMIT 100`,
    params
  );

  const syncedRows = await syncOrdersTrackingIfStale(rows).catch(() => rows);
  sendJson(res, 200, { orders: syncedRows.map(mapOrderRow) });
}

async function handleGetMyOrderDetail(req, res, orderId) {
  const session = await requireCustomer(req);
  const { rows } = await query(
    `SELECT * FROM orders WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [cleanText(orderId, 80), session.user_id]
  );

  const row = rows[0];
  if (!row) throw new AuthError('Order not found.', 404);

  const synced = (await syncOrdersTrackingIfStale([row]).catch(() => [row]))[0];
  sendJson(res, 200, { order: mapOrderRow(synced) });
}

/* ------------------------------------------------------------------ */
/* Admin handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleAdminLogin(req, res) {
  if (!isAdminConfigured()) {
    throw new AuthError(
      'Admin login is not configured. Set ADMIN_EMAIL and ADMIN_PASSWORD in the server environment.',
      503
    );
  }

  const ip = getClientIp(req);
  await rateLimit(`admin:ip:${ip}`, 10, 15 * 60);

  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  await rateLimit(`admin:email:${email || 'unknown'}`, 5, 15 * 60);

  if (!isAdminEmail(email) || !verifyAdminPassword(password)) {
    throw new AuthError('Invalid owner credentials.', 401);
  }

  await deleteExpiredSessions();

  const session = await createSession({
    role: 'admin',
    email,
    ip,
    userAgent: userAgent(req),
  });

  appendCookie(res, buildSessionCookie(session.token, session.expiresAt, req));
  sendJson(res, 200, { admin: { email } });
}

async function handleAdminLogout(req, res) {
  const session = await getSession(req).catch(() => null);
  if (session?.role === 'admin') await deleteSession(session.session_id);
  appendCookie(res, buildClearSessionCookie(req));
  sendJson(res, 200, { ok: true });
}

async function handleAdminMe(req, res) {
  let session = null;
  try {
    session = await getSession(req);
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) throw err;
  }

  if (!session || session.role !== 'admin') {
    sendJson(res, 200, { admin: null });
    return;
  }

  sendJson(res, 200, { admin: { email: session.session_email || '' } });
}

async function handleAdminOrders(req, res) {
  await requireAdmin(req);
  const url = getUrl(req);

  if (req.method === 'PATCH') {
    const body = await readJsonBody(req);
    const id = cleanText(body.id, 80);
    if (!id) throw new AuthError('Order id is required.', 400);

    const status = cleanText(body.status, 40);
    if (status && !ORDER_STATUSES.includes(status)) {
      throw new AuthError('Unknown order status.', 400);
    }

    const trackingNumber = body.trackingNumber === undefined ? null : cleanText(body.trackingNumber, 120);
    const shippingAddress = body.shippingAddress === undefined ? null : cleanText(body.shippingAddress, 500);
    const adminNotes = body.adminNotes === undefined ? null : cleanText(body.adminNotes, 1000);

    const { rows } = await query(
      `UPDATE orders SET
         status = COALESCE(NULLIF($2, ''), status),
         tracking_number = COALESCE($3, tracking_number),
         shipping_address = COALESCE($4, shipping_address),
         admin_notes = COALESCE($5, admin_notes),
         updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [id, status, trackingNumber, shippingAddress, adminNotes]
    );

    if (!rows[0]) throw new AuthError('Order not found.', 404);

    sendJson(res, 200, { order: mapOrderRow(rows[0]) });
    return;
  }

  const status = cleanText(url.searchParams.get('status'), 40);
  const submissionStatus = cleanText(url.searchParams.get('submissionStatus'), 40);
  const search = cleanText(url.searchParams.get('q'), 120);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));

  const params = [];
  const conditions = [];

  if (status && ORDER_STATUSES.includes(status)) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  if (submissionStatus && ['none', 'pending', 'manual_review', 'submitting', 'submitted', 'failed', 'skipped'].includes(submissionStatus)) {
    params.push(submissionStatus);
    conditions.push(`printrove_submission_status = $${params.length}`);
  }

  if (search) {
    params.push(`%${search}%`);
    conditions.push(
      `(id ILIKE $${params.length} OR customer_email ILIKE $${params.length} OR customer_name ILIKE $${params.length} OR printrove_order_number ILIKE $${params.length})`
    );
  }

  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const [{ rows }, counts, pCounts] = await Promise.all([
    query(`SELECT * FROM orders ${where} ORDER BY created_at DESC LIMIT $${params.length}`, params),
    query('SELECT status, count(*)::int AS count FROM orders GROUP BY status'),
    query('SELECT printrove_submission_status, count(*)::int AS count FROM orders GROUP BY printrove_submission_status'),
  ]);

  const syncedRows = await syncOrdersTrackingIfStale(rows).catch(() => rows);

  sendJson(res, 200, {
    orders: syncedRows.map(mapOrderRow),
    statusCounts: Object.fromEntries(counts.rows.map((row) => [row.status, row.count])),
    fulfillmentCounts: Object.fromEntries(pCounts.rows.map((row) => [row.printrove_submission_status || 'none', row.count])),
  });
}

async function handleAdminStats(req, res) {
  await requireAdmin(req);

  const [summary, customers, recent, daily] = await Promise.all([
    query(
      `SELECT
         count(*)::int AS total_orders,
         count(*) FILTER (WHERE status = 'pending')::int AS pending_orders,
         count(*) FILTER (WHERE status = 'paid')::int AS paid_orders,
         count(*) FILTER (WHERE status = 'delivered')::int AS delivered_orders,
         count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_orders,
         COALESCE(sum(total_inr) FILTER (
           WHERE status NOT IN ('pending', 'cancelled')
         ), 0)::int AS revenue_inr
       FROM orders`
    ),
    query('SELECT count(*)::int AS total FROM users'),
    query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 8'),
    query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS date,
              COALESCE(sum(o.total_inr), 0)::int AS revenue_inr,
              count(o.id)::int AS orders
       FROM generate_series(current_date - interval '6 days', current_date, interval '1 day') AS day
       LEFT JOIN orders o
         ON o.created_at::date = day::date
        AND o.status NOT IN ('pending', 'cancelled')
       GROUP BY day
       ORDER BY day`
    ),
  ]);

  sendJson(res, 200, {
    summary: summary.rows[0],
    customers: customers.rows[0]?.total || 0,
    recentOrders: recent.rows.map(mapOrderRow),
    daily: daily.rows,
  });
}

async function handleAdminCustomers(req, res) {
  await requireAdmin(req);

  const { rows } = await query(
    `SELECT id, name, email, phone, tier, credits_inr, points, auth_provider,
            joined_label, created_at
     FROM users ORDER BY created_at DESC LIMIT 500`
  );

  sendJson(res, 200, {
    customers: rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone || '',
      tier: row.tier,
      creditsINR: row.credits_inr,
      points: row.points,
      authProvider: row.auth_provider,
      joinedDate: row.joined_label,
      createdAt: row.created_at,
    })),
  });
}

async function handleAdminDesigns(req, res) {
  await requireAdmin(req);
  const designs = await fetchPrintroveDesigns();
  sendJson(res, 200, { designs, count: designs.length });
}

async function handlePrintroveSync(req, res) {
  await requireAdmin(req);
  const catalogRes = await syncPrintroveCatalogToDb({ reason: 'admin_manual' });

  sendJson(res, 200, {
    status: 'success',
    syncedAt: catalogRes.syncedAt,
    productsCount: catalogRes.products.length,
    designsCount: catalogRes.stats?.designsCount || 0,
    products: catalogRes.products,
    stats: catalogRes.stats,
  });
}

async function handlePrintroveShopifySync(req, res) {
  await requireAdmin(req);
  const result = await syncPrintroveProductsToShopify();
  sendJson(res, 200, result);
}

async function handlePrintroveStatus(req, res) {
  await requireAdmin(req);
  const overview = await getPrintroveAccountOverview();
  sendJson(res, 200, overview);
}

async function handleAdminOrderPrintroveSubmit(req, res, orderId) {
  await requireAdmin(req);
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Order submission requires a database connection.');
  }
  await assertPaymentSchemaReady(getPool(), { handoff: true });
  const cleanOrderId = cleanText(orderId, 80);
  const result = await submitOrderToPrintrove(cleanOrderId, { forceRetry: true });
  const { rows } = await query('SELECT * FROM orders WHERE id = $1', [cleanOrderId]);
  sendJson(res, result.submitted ? 200 : 422, {
    ...result,
    order: rows[0] ? mapOrderRow(rows[0]) : null,
  });
}

async function handleAdminOrderPrintroveSync(req, res, orderId) {
  await requireAdmin(req);
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Order synchronization requires a database connection.');
  }
  await assertPaymentSchemaReady(getPool(), { handoff: true });
  const updated = await syncOrderStatusFromPrintrove(cleanText(orderId, 80));
  if (!updated) throw new AuthError('Order not found.', 404);
  sendJson(res, 200, { ok: true, order: mapOrderRow(updated) });
}

async function handleAdminOrderPrintroveCancel(req, res, orderId) {
  await requireAdmin(req);
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Order cancellation requires a database connection.');
  }
  await assertPaymentSchemaReady(getPool(), { handoff: true });
  const body = await readJsonBody(req).catch(() => ({}));
  const cleanOrderId = cleanText(orderId, 80);
  const result = await cancelPrintroveOrder(
    cleanOrderId,
    cleanText(body.reason || 'Cancelled by merchant admin', 240)
  );
  const { rows } = await query('SELECT * FROM orders WHERE id = $1', [cleanOrderId]);
  sendJson(res, 200, { ok: true, ...result, order: rows[0] ? mapOrderRow(rows[0]) : null });
}

async function handleAdminPrintroveTestConnection(req, res) {
  await requireAdmin(req);
  const overview = await testPrintroveConnection();
  sendJson(res, overview.connected ? 200 : 502, overview);
}

async function handleAdminPrintroveProducts(req, res) {
  await requireAdmin(req);
  const products = await getAdminPrintroveProducts();
  sendJson(res, 200, {
    products,
    count: products.length,
    stats: {
      totalImported: products.length,
      published: products.filter((p) => p.isActive !== false && p.publicationStatus === 'published').length,
      draft: products.filter((p) => p.isActive !== false && p.publicationStatus === 'draft').length,
      archived: products.filter((p) => p.isActive === false || p.publicationStatus === 'archived').length,
      needsAttention: products.filter((p) => p.isActive !== false && (!p.isComplete || !p.inStock || p.attentionReason)).length,
    },
  });
}

async function handleAdminPrintroveProductPatch(req, res, productId) {
  await requireAdmin(req);
  const body = await readJsonBody(req);
  const updated = await updateTrevoriProductSettings(cleanText(productId, 120), body);
  sendJson(res, 200, { ok: true, product: updated });
}

async function handleAdminPrintroveProductRefresh(req, res, productId) {
  await requireAdmin(req);
  const updated = await refreshSinglePrintroveProduct(cleanText(productId, 120));
  sendJson(res, 200, { ok: true, product: updated });
}

async function handleAdminPrintroveProductLibraryPatch(req, res, productId) {
  await requireAdmin(req);
  const body = await readJsonBody(req);
  const updated = await updatePrintroveLibraryProduct(cleanText(productId, 120), body);
  sendJson(res, 200, { ok: true, product: updated });
}

async function handleAdminPrintroveProductCreate(req, res) {
  await requireAdmin(req);
  const body = await readJsonBody(req, 2 * 1024 * 1024);
  const product = await createPrintroveProductFromDesign(body);
  sendJson(res, 201, { ok: true, product });
}

async function handleAdminPrintroveCatalog(req, res) {
  await requireAdmin(req);
  const params = getUrl(req).searchParams;
  const categoryId = params.get('categoryId');
  const productId = params.get('productId');
  if (categoryId && productId) {
    const product = await getPrintroveCatalogProductDetail(categoryId, productId);
    sendJson(res, 200, { product });
    return;
  }
  const categories = await getPrintroveCatalogTree();
  sendJson(res, 200, { categories });
}

async function handleAdminPrintroveDesigns(req, res) {
  await requireAdmin(req);
  if (req.method === 'POST') {
    const body = await readJsonBody(req, 12 * 1024 * 1024);
    let fileBuffer = null;
    let mimeType = 'image/png';
    if (body?.dataUrl && typeof body.dataUrl === 'string') {
      const match = body.dataUrl.match(/^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=]+)$/);
      if (!match) {
        throw new AuthError('Design upload requires a valid PNG or JPEG image.', 400);
      }
      mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
      fileBuffer = Buffer.from(match[2], 'base64');
      if (fileBuffer.length > 10 * 1024 * 1024) {
        throw new AuthError('Design image exceeds 10 MB upload limit.', 413);
      }
    }
    const design = await uploadPrintroveDesign({
      url: body?.url,
      name: body?.name,
      fileBuffer,
      filename: body?.filename || (mimeType === 'image/jpeg' ? 'design.jpg' : 'design.png'),
      mimeType,
    });
    sendJson(res, 201, { ok: true, design });
    return;
  }

  const syncFirst = getUrl(req).searchParams.get('refresh') === 'true';
  const designs = await getAdminPrintroveDesigns({ syncFirst });
  sendJson(res, 200, { designs, count: designs.length });
}

async function handleAdminPrintroveSettings(req, res) {
  await requireAdmin(req);
  if (req.method === 'PATCH') {
    const body = await readJsonBody(req);
    const settings = await updatePrintroveSettings(body, { resyncPricing: body?.resyncPricing !== false });
    sendJson(res, 200, { ok: true, settings });
    return;
  }
  const settings = await getPrintroveSettings();
  sendJson(res, 200, { settings });
}

async function handleAdminPrintroveLogs(req, res) {
  await requireAdmin(req);
  const limit = Number(getUrl(req).searchParams.get('limit') || 50);
  const logs = await getPrintroveSyncLogs(limit);
  sendJson(res, 200, { logs });
}

async function handleAdminPrintroveSyncOrders(req, res) {
  await requireAdmin(req);
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Order synchronization requires a database connection.');
  }
  await assertPaymentSchemaReady(getPool(), { handoff: true });
  const shopifyPoll = await pollShopifyPaidOrdersIntoDb(20).catch((err) => ({
    polled: 0,
    ingested: 0,
    heldForReview: 0,
    orderIdsToSubmit: [],
    error: err?.message,
  }));
  const orderSync = await syncAllActivePrintroveOrders();
  sendJson(res, 200, {
    ok: true,
    shopifyPoll,
    shopifySubmissions: [],
    orderSync,
  });
}

function assertCronAuthorized(req) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) {
    throw new AuthError('Cron secret is not configured. Set CRON_SECRET.', 503);
  }

  const header = String(req.headers?.authorization || '');
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!timingSafeStringEqual(bearer, secret)) {
    throw new AuthError('Unauthorized.', 401);
  }
}

async function handleCronBackup(req, res) {
  assertCronAuthorized(req);
  const summary = await createBackup({ label: 'scheduled' });
  sendJson(res, 200, { ok: true, backup: summary });
}

async function handleCronPrintroveSync(req, res) {
  assertCronAuthorized(req);
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError('Printrove scheduled sync requires a database connection.');
  }
  const catalogRes = await syncPrintroveCatalogToDb({ reason: 'cron' });
  sendJson(res, 200, {
    ok: true,
    syncedAt: catalogRes.syncedAt,
    productsCount: catalogRes.products.length,
    stats: catalogRes.stats,
  });
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

export async function handleApiRequest(req, res) {
  const path = getPath(req);
  if (!path.startsWith('/api/')) return false;

  const method = String(req.method || 'GET').toUpperCase();

  try {
    // This authenticated, Preview-only check is independent of application tables.
    if (path === '/api/internal/preview-database-identity') {
      await handlePreviewDatabaseDiagnostic(req, res);
      return true;
    }
    if (!path.startsWith('/api/webhooks/')) {
      assertSameOrigin(req);
    }

    const route = async (handler) => {
      await handler(req, res);
      return true;
    };

    // ---- Auth ----
    if (path === '/api/auth/register' && method === 'POST') return await route(handleRegister);
    if (path === '/api/auth/login' && method === 'POST') return await route(handleLogin);
    if (path === '/api/auth/google' && method === 'POST') return await route(handleGoogleLogin);
    if (path === '/api/auth/logout' && method === 'POST') return await route(handleLogout);
    if (path === '/api/auth/me' && method === 'GET') return await route(handleMe);
    if (path === '/api/auth/profile' && method === 'PATCH') return await route(handleProfileUpdate);
    if (path === '/api/auth/password' && method === 'POST') return await route(handlePasswordChange);
    if (path === '/api/auth/forgot-password' && method === 'POST') return await route(handleForgotPassword);
    if (path === '/api/auth/reset-password' && method === 'POST') return await route(handleResetPassword);

    // ---- Orders / payments / webhooks ----
    if (path === '/api/orders' && method === 'GET') return await route(handleListMyOrders);
    const orderDetailMatch = path.match(/^\/api\/orders\/([^/]+)$/);
    if (orderDetailMatch && method === 'GET') {
      return await route((request, response) =>
        handleGetMyOrderDetail(request, response, decodeURIComponent(orderDetailMatch[1]))
      );
    }
    if (path === '/api/razorpay/create-order' && method === 'POST') return await route(handleCreateOrder);
    if (path === '/api/razorpay/verify' && method === 'POST') return await route(handleVerifyPayment);
    if (path === '/api/webhooks/razorpay' && method === 'POST') return await route(handleRazorpayWebhook);
    if (path === '/api/webhooks/printrove' && method === 'POST') return await route(handlePrintroveWebhookRoute);
    if (path === '/api/webhooks/shopify/orders' && method === 'POST') return await route(handleShopifyOrderWebhookRoute);

    // ---- Storefront live catalog & cart verification ----
    if (path === '/api/products' && method === 'GET') {
      return await route(async (request, response) => {
        const force = getUrl(request).searchParams.get('refresh') === 'true';
        const catalog = await getLiveServerCatalog(force, { req: request });
        sendJson(response, 200, {
          status: 'success',
          products: catalog.products,
          collections: catalog.collections || [],
          count: catalog.products.length,
          meta: catalog.meta,
        });
      });
    }
    const productDetailMatch = path.match(/^\/api\/products\/([^/]+)$/);
    if (productDetailMatch && method === 'GET') {
      return await route(async (request, response) => {
        const pid = decodeURIComponent(productDetailMatch[1]);
        const catalog = await getLiveServerCatalog(false, { req: request });
        const found = catalog.products.find((p) => p.id === pid || String(p.handle || '') === pid);
        if (!found) {
          sendJson(response, 404, { error: 'Product not found.' });
          return;
        }
        sendJson(response, 200, { product: found });
      });
    }
    if ((path === '/api/cart/verify' || path === '/api/v1/checkout/quote') && method === 'POST') {
      return await route(handleCartVerify);
    }

    // ---- Admin ----
    if (path === '/api/admin/login' && method === 'POST') return await route(handleAdminLogin);
    if (path === '/api/admin/logout' && method === 'POST') return await route(handleAdminLogout);
    if (path === '/api/admin/me' && method === 'GET') return await route(handleAdminMe);
    if (path === '/api/admin/orders' && (method === 'GET' || method === 'PATCH')) return await route(handleAdminOrders);
    const adminOrderSubmitMatch = path.match(/^\/api\/admin\/orders\/([^/]+)\/printrove-submit$/);
    if (adminOrderSubmitMatch && method === 'POST') {
      return await route((request, response) =>
        handleAdminOrderPrintroveSubmit(request, response, decodeURIComponent(adminOrderSubmitMatch[1]))
      );
    }
    const adminOrderSyncMatch = path.match(/^\/api\/admin\/orders\/([^/]+)\/printrove-sync$/);
    if (adminOrderSyncMatch && method === 'POST') {
      return await route((request, response) =>
        handleAdminOrderPrintroveSync(request, response, decodeURIComponent(adminOrderSyncMatch[1]))
      );
    }
    const adminOrderCancelMatch = path.match(/^\/api\/admin\/orders\/([^/]+)\/printrove-cancel$/);
    if (adminOrderCancelMatch && method === 'POST') {
      return await route((request, response) =>
        handleAdminOrderPrintroveCancel(request, response, decodeURIComponent(adminOrderCancelMatch[1]))
      );
    }
    if (path === '/api/admin/printrove/overview' && method === 'GET') return await route(handlePrintroveStatus);
    if (path === '/api/admin/printrove/test-connection' && method === 'POST') return await route(handleAdminPrintroveTestConnection);
    if (path === '/api/admin/printrove/products' && method === 'GET') return await route(handleAdminPrintroveProducts);
    if (path === '/api/admin/printrove/products/create' && method === 'POST') return await route(handleAdminPrintroveProductCreate);
    const adminProdRefreshMatch = path.match(/^\/api\/admin\/printrove\/products\/([^/]+)\/refresh$/);
    if (adminProdRefreshMatch && method === 'POST') {
      return await route((request, response) =>
        handleAdminPrintroveProductRefresh(request, response, decodeURIComponent(adminProdRefreshMatch[1]))
      );
    }
    const adminProdLibraryMatch = path.match(/^\/api\/admin\/printrove\/products\/([^/]+)\/library$/);
    if (adminProdLibraryMatch && method === 'PATCH') {
      return await route((request, response) =>
        handleAdminPrintroveProductLibraryPatch(request, response, decodeURIComponent(adminProdLibraryMatch[1]))
      );
    }
    const adminProdPatchMatch = path.match(/^\/api\/admin\/printrove\/products\/([^/]+)$/);
    if (adminProdPatchMatch && method === 'PATCH') {
      return await route((request, response) =>
        handleAdminPrintroveProductPatch(request, response, decodeURIComponent(adminProdPatchMatch[1]))
      );
    }
    if (path === '/api/admin/printrove/catalog' && method === 'GET') return await route(handleAdminPrintroveCatalog);
    if (path === '/api/admin/printrove/designs' && (method === 'GET' || method === 'POST')) {
      return await route(handleAdminPrintroveDesigns);
    }
    if (path === '/api/admin/printrove/settings' && (method === 'GET' || method === 'PATCH')) {
      return await route(handleAdminPrintroveSettings);
    }
    if (path === '/api/admin/printrove/logs' && method === 'GET') return await route(handleAdminPrintroveLogs);
    if (path === '/api/admin/printrove/sync-products' && method === 'POST') return await route(handlePrintroveSync);
    if (path === '/api/admin/printrove/sync-orders' && method === 'POST') return await route(handleAdminPrintroveSyncOrders);
    if (path === '/api/admin/printrove/sync-shopify' && method === 'POST') return await route(handlePrintroveShopifySync);
    if (path === '/api/admin/stats' && method === 'GET') return await route(handleAdminStats);
    if (path === '/api/admin/customers' && method === 'GET') return await route(handleAdminCustomers);
    if (path === '/api/admin/designs' && method === 'GET') return await route(handleAdminDesigns);
    if (path === '/api/admin/backups' && (method === 'GET' || method === 'POST')) return await route(handleBackups);
    if (path === '/api/admin/export' && method === 'GET') return await route(handleExport);

    // ---- Shopify Storefront proxy ----
    // The Storefront API token stays on the server. The browser only talks to
    // this same-origin route, so the token is never shipped in client code.
    if (path === '/api/shopify/graphql' && method === 'POST') {
      return await route(async (request, response) => {
        const body = await readJsonBody(request);
        if (!body || typeof body.query !== 'string') {
          sendJson(response, 400, { errors: [{ message: 'Missing GraphQL query' }] });
          return;
        }

        const upstream = await shopifyGraphql(body.query, body.variables || {}, { req: request });
        setSecurityHeaders(response);
        response.statusCode = upstream.status;
        response.setHeader('Content-Type', upstream.contentType);
        response.end(upstream.body);
      });
    }

    // ---- Shopify checkout ----
    // Cart creation also runs on the server so the browser never needs a token.
    if (path === '/api/shopify/checkout' && method === 'POST') {
      return await route(async (request, response) => {
        const body = await readJsonBody(request);
        const checkoutUrl = await createShopifyCheckoutUrl(body?.lineItems, {
          countryCode: body?.countryCode,
          discountCode: body?.discountCode,
          req: request,
        });
        sendJson(response, 200, { checkoutUrl });
      });
    }

    // ---- AI Fashion Stylist & Live Catalog Search ----
    if (path === '/api/ai/catalog' && method === 'GET') {
      return await route(async (request, response) => {
        const force = getUrl(request).searchParams.get('refresh') === 'true';
        const catalog = await getLiveServerCatalog(force, { req: request });
        sendJson(response, 200, catalog);
      });
    }

    if (path === '/api/ai/chat' && method === 'POST') {
      return await route(async (request, response) => {
        const ip = getClientIp(request);
        if (isDatabaseConfigured()) {
          await rateLimit(`ai:chat:${ip}`, 40, 60);
        }
        const body = await readJsonBody(request, 8 * 1024 * 1024);
        const result = await handleStylistChat({
          message: body?.message,
          imageDataUrl: body?.image,
          history: body?.history,
          preferences: body?.preferences,
          pageContext: body?.pageContext,
          req: request,
        });
        sendJson(response, result.status, result.payload);
      });
    }

    if (path === '/api/ai/vision' && method === 'POST') {
      return await route(async (request, response) => {
        const ip = getClientIp(request);
        if (isDatabaseConfigured()) {
          await rateLimit(`ai:vision:${ip}`, 20, 60);
        }
        const body = await readJsonBody(request, 8 * 1024 * 1024);
        const result = await handleFashionVision({ imageDataUrl: body?.image, req: request });
        sendJson(response, result.status, result.payload);
      });
    }

    // ---- Printrove ----
    if (path === '/api/printrove/products' && method === 'GET') {
      return await route(async (_req, response) => {
        const force = getUrl(req).searchParams.get('refresh') === 'true';
        const products = await fetchPrintroveStoreProducts(undefined, force);
        sendJson(response, 200, { status: 'success', products, count: products.length });
      });
    }
    const pincodeMatch = path.match(/^\/api\/printrove\/pincode\/([^/]+)$/);
    if (pincodeMatch && method === 'GET') {
      return await route(async (_req, response) => {
        const result = await lookupPrintrovePincode(decodeURIComponent(pincodeMatch[1]));
        sendJson(response, 200, result);
      });
    }
    if (path === '/api/printrove/serviceability' && method === 'GET') {
      return await route(async (_req, response) => {
        const params = getUrl(req).searchParams;
        const couriers = await checkPrintroveServiceability({
          country: params.get('country') || 'India',
          pincode: params.get('pincode') || '',
          weightGrams: Number(params.get('weight') || 350),
          cod: params.get('cod') === 'true',
        });
        sendJson(response, 200, { status: 'success', couriers });
      });
    }
    if (path === '/api/printrove/designs' && method === 'GET') return await route(handleAdminDesigns);
    if (path === '/api/printrove/status' && method === 'GET') return await route(handlePrintroveStatus);
    if (path === '/api/printrove/sync' && method === 'POST') {
      return await route(handlePrintroveSync);
    }
    if (path === '/api/printrove/sync-shopify' && method === 'POST') {
      return await route(handlePrintroveShopifySync);
    }

    // ---- Cron ----
    if (path === '/api/cron/backup' && (method === 'GET' || method === 'POST')) {
      return await route(handleCronBackup);
    }
    if (path === '/api/cron/printrove-sync' && method === 'GET') {
      return await route(handleCronPrintroveSync);
    }

    return false;
  } catch (err) {
    // Check by name/status as well as instanceof: Vite bundles the config and
    // can create duplicate class identities in development.
    if (['42P01', '42703'].includes(err?.code)) {
      sendJson(res, 503, { error: 'Required application storage is not initialized. Contact support.' });
      return true;
    }
    const status = Number(err?.status);
    const isKnown =
      err instanceof AuthError ||
      err instanceof DatabaseNotConfiguredError ||
      err instanceof MailNotConfiguredError ||
      err instanceof ShopifyConfigError ||
      err instanceof ShopifyRequestError ||
      err instanceof PrintroveConfigError ||
      err instanceof PrintroveApiError ||
      err?.name === 'AuthError' ||
      err?.name === 'DatabaseNotConfiguredError' ||
      err?.name === 'PaymentSchemaNotReadyError' ||
      err?.name === 'MailNotConfiguredError' ||
      err?.name === 'MailDeliveryError' ||
      err?.name === 'RazorpayConfigError' ||
      err?.name === 'RazorpayRequestError' ||
      err?.name === 'ShopifyConfigError' ||
      err?.name === 'ShopifyRequestError' ||
      err?.name === 'PrintroveConfigError' ||
      err?.name === 'PrintroveApiError';

    if (isKnown) {
      sendJson(res, status >= 400 && status < 600 ? status : 400, {
        error: err.message || 'Request failed.',
        ...(err.code ? { code: err.code } : {}),
        ...(Array.isArray(err.missing) && err.missing.length > 0 ? { missing: err.missing } : {}),
      });
      return true;
    }

    console.error(`[api] ${method} ${path} failed:`, err?.message || err);
    sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
    return true;
  }
}
