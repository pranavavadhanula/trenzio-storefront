/**
 * TREVORI API router.
 *
 * One implementation shared by the Vite dev middleware, the standalone Node
 * server, and the Vercel serverless functions in /api. Keeping the logic in a
 * single place means local development and production behave identically.
 */
import crypto from 'node:crypto';
import { DatabaseNotConfiguredError, ensureSchema, getPool, isDatabaseConfigured, query } from './db.mjs';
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
import { createRazorpayOrder, verifyRazorpayPaymentSignature } from './razorpay.mjs';
import { computeOrderTotals, findCoupon } from './pricing.mjs';
import { createBackup, exportStoreData, listBackups } from './backup.mjs';
import { fetchPrintroveDesigns, fetchPrintroveStoreProducts } from './printrove.mjs';
import {
  ShopifyConfigError,
  ShopifyRequestError,
  createShopifyCheckoutUrl,
  shopifyGraphql,
} from './shopify.mjs';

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

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      if (!req.body.trim()) return {};
      return JSON.parse(req.body);
    }
    if (Buffer.isBuffer(req.body)) {
      const text = req.body.toString('utf8');
      return text.trim() ? JSON.parse(text) : {};
    }
    return req.body;
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new AuthError('Request payload is too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new AuthError('Invalid JSON body.', 400));
      }
    });

    req.on('error', reject);
  });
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

  if (!email || !isValidEmail(email) || profile?.email_verified === false) {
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

async function handleForgotPassword(req, res) {
  const ip = getClientIp(req);
  await rateLimit(`otp:ip:${ip}`, 10, 15 * 60);

  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email || body.identifier);

  if (!isValidEmail(email)) {
    throw new AuthError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
  }

  await rateLimit(`otp:email:${email}`, 5, 15 * 60);

  // Strictly look up the registered member by email; unregistered emails never receive an OTP.
  const { rows: userRows } = await query(
    'SELECT id, name, email FROM users WHERE lower(email) = lower($1) LIMIT 1',
    [email]
  );
  const registeredUser = userRows[0];

  if (!registeredUser) {
    throw new AuthError(
      'No registered TREVORI account found for this email address. Verification OTPs can only be sent to registered email IDs.',
      404,
      'EMAIL_NOT_REGISTERED'
    );
  }

  // Enforce cooldown between consecutive OTP dispatches for the same registered account.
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
      const waitSec = OTP_RESEND_COOLDOWN_SECONDS - elapsedSec;
      throw new AuthError(
        `A verification OTP was just sent. Please wait ${waitSec}s before requesting a new code.`,
        429,
        'OTP_COOLDOWN'
      );
    }
  }

  if (!isMailerConfigured()) {
    throw new MailNotConfiguredError();
  }

  const otp = generateNumericOtp(6);
  const otpHash = hashOtp(otp);
  const otpId = `otp_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

  // Clean up expired rows and invalidate prior unused codes for this account.
  await query('DELETE FROM password_reset_otps WHERE expires_at < now() - interval \'1 day\'');
  await query(
    'UPDATE password_reset_otps SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
    [registeredUser.id]
  );

  await query(
    `INSERT INTO password_reset_otps (id, user_id, email, otp_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [otpId, registeredUser.id, registeredUser.email, otpHash, expiresAt]
  );

  try {
    // Recipient is strictly bound to registeredUser.email from PostgreSQL.
    await sendPasswordResetOtpEmail({
      toEmail: registeredUser.email,
      recipientName: registeredUser.name,
      otp,
      expiresMinutes: OTP_EXPIRY_MINUTES,
    });
  } catch (err) {
    // Remove un-delivered OTP so the customer does not get locked into a cooldown for a failed send.
    await query('DELETE FROM password_reset_otps WHERE id = $1', [otpId]).catch(() => {});
    throw err;
  }

  sendJson(res, 200, {
    ok: true,
    email: registeredUser.email,
    expiresInMinutes: OTP_EXPIRY_MINUTES,
    cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    message: `A 6-digit verification OTP has been sent to ${registeredUser.email}.`,
  });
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
    throw new AuthError(
      'No registered TREVORI account found for this email address.',
      404,
      'EMAIL_NOT_REGISTERED'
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
    await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
      registeredUser.id,
      passwordHash,
    ]);
    await client.query('UPDATE password_reset_otps SET used_at = now() WHERE id = $1', [
      activeOtp.id,
    ]);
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
    adminNotes: row.admin_notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at,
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
      name: cleanText(item.name, 200),
      size: cleanText(item.size, 20),
      color: cleanText(item.color, 40),
      quantity,
      unitPriceINR,
    };
  });
}

async function handleCreateOrder(req, res) {
  const body = await readJsonBody(req);
  const items = sanitizeLineItems(body.items);
  const couponCode = cleanText(body.couponCode, 40).toUpperCase();

  const subtotalINR = items.reduce((sum, item) => sum + item.unitPriceINR * item.quantity, 0);
  const coupon = findCoupon(couponCode, subtotalINR);
  const totals = computeOrderTotals(subtotalINR, coupon);

  if (totals.totalINR <= 0) {
    throw new AuthError('This order is not payable. Please review your bag.', 400);
  }

  const notes = {
    ...(body.notes && typeof body.notes === 'object' ? body.notes : {}),
    coupon: coupon?.code || '',
    itemCount: String(items.reduce((count, item) => count + item.quantity, 0)),
    subtotalINR: String(totals.subtotalINR),
    shippingINR: String(totals.shippingINR),
  };

  const razorpayOrder = await createRazorpayOrder({
    amountINR: totals.totalINR,
    currency: 'INR',
    receipt: body.receipt,
    notes,
  });

  let publicOrderId = null;

  if (isDatabaseConfigured()) {
    try {
      await ensureSchema();

      const session = await getSession(req).catch(() => null);
      const customer = body.customer && typeof body.customer === 'object' ? body.customer : {};

      const customerName = cleanName(customer.name || session?.name || '');
      const customerEmail = normalizeEmail(customer.email || session?.email || '');
      const customerPhone = cleanText(customer.phone || session?.phone || '', 40);
      const shippingAddress = cleanText(body.shippingAddress || customer.address || '', 500);

      publicOrderId = generateOrderId();

      await query(
        `INSERT INTO orders (id, razorpay_order_id, user_id, customer_name, customer_email,
                             customer_phone, items, coupon_code, subtotal_inr, discount_inr,
                             shipping_inr, total_inr, currency, status, shipping_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'INR', 'pending', $13)`,
        [
          publicOrderId,
          razorpayOrder.orderId,
          session?.user_id || null,
          customerName,
          customerEmail,
          customerPhone,
          JSON.stringify(items),
          coupon?.code || null,
          totals.subtotalINR,
          totals.discountINR,
          totals.shippingINR,
          totals.totalINR,
          shippingAddress,
        ]
      );
    } catch (err) {
      // Never block a customer's payment because persistence hiccuped.
      console.error('[orders] Could not persist pending order:', err?.message || err);
      publicOrderId = null;
    }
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

  const verified = verifyRazorpayPaymentSignature({
    orderId: body.razorpay_order_id,
    paymentId: body.razorpay_payment_id,
    signature: body.razorpay_signature,
  });

  if (!verified) {
    sendJson(res, 422, { verified: false, error: 'Payment signature verification failed.' });
    return;
  }

  let publicOrderId = null;

  if (isDatabaseConfigured()) {
    try {
      await ensureSchema();
      const { rows } = await query(
        `UPDATE orders
         SET status = CASE WHEN status = 'pending' THEN 'paid' ELSE status END,
             razorpay_payment_id = $2,
             paid_at = COALESCE(paid_at, now()),
             updated_at = now()
         WHERE razorpay_order_id = $1
         RETURNING id`,
        [body.razorpay_order_id, body.razorpay_payment_id]
      );
      publicOrderId = rows[0]?.id || null;
    } catch (err) {
      console.error('[orders] Could not mark order paid:', err?.message || err);
    }
  }

  sendJson(res, 200, {
    verified: true,
    orderId: body.razorpay_order_id,
    paymentId: body.razorpay_payment_id,
    publicOrderId,
  });
}

async function handleListMyOrders(req, res) {
  const session = await requireCustomer(req);
  const search = cleanText(getUrl(req).searchParams.get('q'), 120);

  const params = [session.user_id];
  let filter = 'user_id = $1';

  if (search) {
    params.push(`%${search}%`);
    filter += ` AND (id ILIKE $2 OR razorpay_payment_id ILIKE $2)`;
  }

  const { rows } = await query(
    `SELECT * FROM orders WHERE ${filter} ORDER BY created_at DESC LIMIT 100`,
    params
  );

  sendJson(res, 200, { orders: rows.map(mapOrderRow) });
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
  const search = cleanText(url.searchParams.get('q'), 120);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));

  const params = [];
  const conditions = [];

  if (status && ORDER_STATUSES.includes(status)) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  if (search) {
    params.push(`%${search}%`);
    conditions.push(
      `(id ILIKE $${params.length} OR customer_email ILIKE $${params.length} OR customer_name ILIKE $${params.length})`
    );
  }

  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const [{ rows }, counts] = await Promise.all([
    query(`SELECT * FROM orders ${where} ORDER BY created_at DESC LIMIT $${params.length}`, params),
    query('SELECT status, count(*)::int AS count FROM orders GROUP BY status'),
  ]);

  sendJson(res, 200, {
    orders: rows.map(mapOrderRow),
    statusCounts: Object.fromEntries(counts.rows.map((row) => [row.status, row.count])),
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
  const [products, designs] = await Promise.all([
    fetchPrintroveStoreProducts(undefined, true),
    fetchPrintroveDesigns(),
  ]);

  sendJson(res, 200, {
    status: 'success',
    syncedAt: new Date().toISOString(),
    productsCount: products.length,
    designsCount: designs.length,
    products,
    designs,
  });
}

async function handleBackups(req, res) {
  await requireAdmin(req);

  if (req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    const summary = await createBackup({ label: body?.label });
    sendJson(res, 201, { backup: summary });
    return;
  }

  const backups = await listBackups();
  sendJson(res, 200, { backups });
}

async function handleExport(req, res) {
  await requireAdmin(req);
  const data = await exportStoreData();
  const filename = `trevori-export-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  sendJson(res, 200, data);
}

async function handleCronBackup(req, res) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) {
    throw new AuthError('Backup cron is not configured. Set CRON_SECRET.', 503);
  }

  const header = String(req.headers?.authorization || '');
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const provided = bearer || cleanText(getUrl(req).searchParams.get('secret'), 200);

  if (!timingSafeStringEqual(provided, secret)) {
    throw new AuthError('Unauthorized.', 401);
  }

  const summary = await createBackup({ label: 'scheduled' });
  sendJson(res, 200, { ok: true, backup: summary });
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

export async function handleApiRequest(req, res) {
  const path = getPath(req);
  if (!path.startsWith('/api/')) return false;

  const method = String(req.method || 'GET').toUpperCase();

  try {
    assertSameOrigin(req);

    if (isDatabaseConfigured()) {
      await ensureSchema();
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

    // ---- Orders / payments ----
    if (path === '/api/orders' && method === 'GET') return await route(handleListMyOrders);
    if (path === '/api/razorpay/create-order' && method === 'POST') return await route(handleCreateOrder);
    if (path === '/api/razorpay/verify' && method === 'POST') return await route(handleVerifyPayment);

    // ---- Admin ----
    if (path === '/api/admin/login' && method === 'POST') return await route(handleAdminLogin);
    if (path === '/api/admin/logout' && method === 'POST') return await route(handleAdminLogout);
    if (path === '/api/admin/me' && method === 'GET') return await route(handleAdminMe);
    if (path === '/api/admin/orders' && (method === 'GET' || method === 'PATCH')) return await route(handleAdminOrders);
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

        const upstream = await shopifyGraphql(body.query, body.variables || {});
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
        });
        sendJson(response, 200, { checkoutUrl });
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
    if (path === '/api/printrove/designs' && method === 'GET') return await route(handleAdminDesigns);
    if (path === '/api/printrove/sync' && (method === 'POST' || method === 'GET')) {
      return await route(handlePrintroveSync);
    }

    // ---- Cron ----
    if (path === '/api/cron/backup' && (method === 'GET' || method === 'POST')) {
      return await route(handleCronBackup);
    }

    return false;
  } catch (err) {
    // Check by name/status as well as instanceof: Vite bundles the config and
    // can create duplicate class identities in development.
    const status = Number(err?.status);
    const isKnown =
      err instanceof AuthError ||
      err instanceof DatabaseNotConfiguredError ||
      err instanceof MailNotConfiguredError ||
      err instanceof ShopifyConfigError ||
      err instanceof ShopifyRequestError ||
      err?.name === 'AuthError' ||
      err?.name === 'DatabaseNotConfiguredError' ||
      err?.name === 'MailNotConfiguredError' ||
      err?.name === 'MailDeliveryError' ||
      err?.name === 'RazorpayConfigError' ||
      err?.name === 'RazorpayRequestError' ||
      err?.name === 'ShopifyConfigError' ||
      err?.name === 'ShopifyRequestError';

    if (isKnown) {
      sendJson(res, status >= 400 && status < 600 ? status : 400, {
        error: err.message || 'Request failed.',
        ...(err.code ? { code: err.code } : {}),
      });
      return true;
    }

    console.error(`[api] ${method} ${path} failed:`, err?.message || err);
    sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
    return true;
  }
}
