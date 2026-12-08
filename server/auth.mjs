/**
 * Server-side authentication primitives.
 *
 * - Passwords are hashed with scrypt (never stored or logged in plaintext).
 * - Sessions are random tokens stored hashed in Postgres and delivered through
 *   HttpOnly, SameSite=Strict cookies. Nothing sensitive is kept in localStorage.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { query } from './db.mjs';

const scryptAsync = promisify(crypto.scrypt);

export const SESSION_COOKIE = 'trevori_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export class AuthError extends Error {
  constructor(message, status = 400, code) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    if (code) this.code = code;
  }
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''));
}

export function assertPasswordStrength(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new AuthError('Password must be at least 8 characters long.');
  }
  if (password.length > 128) {
    throw new AuthError('Password is too long (maximum 128 characters).');
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new AuthError('Password must include at least one letter and one number.');
  }
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });

  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;

  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [, n, r, p, saltHex, hashHex] = parts;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (!salt.length || !expected.length) return false;

  const derived = await scryptAsync(password, salt, expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT_MAXMEM,
  });

  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Generates a cryptographically uniform numeric OTP (default 6 digits).
 */
export function generateNumericOtp(digits = 6) {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits;
  return String(crypto.randomInt(min, max));
}

/**
 * Hashes a short-lived OTP using a random per-OTP salt + SHA-256.
 */
export function hashOtp(otp) {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHash('sha256').update(`${salt}:${String(otp).trim()}`).digest('hex');
  return `${salt}:${digest}`;
}

export function verifyOtpHash(otp, storedHash) {
  if (!otp || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const actual = crypto.createHash('sha256').update(`${salt}:${String(otp).trim()}`).digest();
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const chunk of cookieHeader.split(';')) {
    const index = chunk.indexOf('=');
    if (index === -1) continue;
    const key = chunk.slice(0, index).trim();
    const value = chunk.slice(index + 1).trim();
    if (key) cookies[key] = decodeURIComponent(value);
  }

  return cookies;
}

export function isSecureRequest(req) {
  const forwardedProto = req.headers?.['x-forwarded-proto'];
  if (typeof forwardedProto === 'string' && forwardedProto) {
    return forwardedProto.split(',')[0].trim() === 'https';
  }
  if (req.socket?.encrypted) return true;

  const host = String(req.headers?.host || '').split(':')[0].toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return false;

  return process.env.NODE_ENV === 'production' && process.env.ALLOW_INSECURE_COOKIES !== 'true';
}

export function buildSessionCookie(token, expiresAt, req) {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Expires=${expiresAt.toUTCString()}`,
    `Max-Age=${maxAge}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(req) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

export async function createSession({ userId, role = 'customer', email, ip, userAgent }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const id = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await query(
    `INSERT INTO sessions (id, user_id, role, email, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, userId || null, role, email || null, expiresAt, ip || null, String(userAgent || '').slice(0, 400)]
  );

  return { token, expiresAt };
}

export async function getSession(req) {
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const id = hashSessionToken(token);
  const { rows } = await query(
    `SELECT s.id AS session_id, s.role, s.email AS session_email, s.expires_at,
            u.id AS user_id, u.name, u.email, u.phone, u.tier, u.credits_inr, u.points,
            u.picture, u.auth_provider, u.joined_label, u.created_at,
            (u.password_hash IS NOT NULL) AS has_password
     FROM sessions s
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id = $1 AND s.expires_at > now()`,
    [id]
  );

  return rows[0] || null;
}

export async function deleteSession(sessionId) {
  if (!sessionId) return;
  await query('DELETE FROM sessions WHERE id = $1', [sessionId]);
}

export async function deleteOtherUserSessions(userId, keepSessionId) {
  if (!userId) return;
  await query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [userId, keepSessionId || '']);
}

export async function deleteAllUserSessions(userId) {
  if (!userId) return;
  await query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

export async function deleteExpiredSessions() {
  await query('DELETE FROM sessions WHERE expires_at < now()');
}

export function publicUserFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    tier: row.tier || 'Noir Member',
    points: row.points || 0,
    creditsINR: row.credits_inr || 0,
    joinedDate: row.joined_label || '',
    picture: row.picture || undefined,
    authProvider: row.auth_provider || 'email',
    hasPassword: Boolean(row.password_hash),
    role: 'customer',
  };
}

export function sessionToProfile(session) {
  if (!session) return null;

  if (session.role === 'admin') {
    return {
      id: 'admin',
      name: 'Atelier Owner',
      email: session.session_email || getAdminConfig().email,
      phone: '',
      tier: 'Owner',
      points: 0,
      creditsINR: 0,
      joinedDate: '',
      authProvider: 'email',
      hasPassword: true,
      role: 'admin',
    };
  }

  return {
    id: session.user_id,
    name: session.name,
    email: session.email,
    phone: session.phone || '',
    tier: session.tier || 'Noir Member',
    points: session.points || 0,
    creditsINR: session.credits_inr || 0,
    joinedDate: session.joined_label || '',
    picture: session.picture || undefined,
    authProvider: session.auth_provider || 'email',
    hasPassword: Boolean(session.has_password),
    role: 'customer',
  };
}

/* ------------------------------------------------------------------ */
/* Admin owner credentials (environment only — never in the repo)      */
/* ------------------------------------------------------------------ */

export function getAdminConfig() {
  return {
    email: normalizeEmail(process.env.ADMIN_EMAIL),
    password: process.env.ADMIN_PASSWORD || '',
  };
}

export function isAdminConfigured() {
  const config = getAdminConfig();
  return Boolean(config.email && config.password);
}

export function isAdminEmail(email) {
  const config = getAdminConfig();
  return Boolean(config.email) && normalizeEmail(email) === config.email;
}

function timingSafeStringEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function verifyAdminPassword(password) {
  const config = getAdminConfig();
  if (!config.email || !config.password) return false;
  return timingSafeStringEqual(password, config.password);
}

/* ------------------------------------------------------------------ */
/* Request helpers                                                     */
/* ------------------------------------------------------------------ */

export function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp) return realIp;
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * Blocks cross-site state-changing requests. SameSite=Strict already covers
 * most cases; this is defence in depth.
 */
export function assertSameOrigin(req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return;

  const origin = req.headers?.origin;
  if (!origin) return;

  const hostHeader = req.headers?.['x-forwarded-host'] || req.headers?.host;
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : '';

  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new AuthError('Invalid request origin.', 403);
  }

  if (!host || originHost !== host) {
    throw new AuthError('Cross-origin request blocked.', 403);
  }
}

/**
 * Database-backed fixed-window rate limiter. Works across serverless instances.
 */
export async function rateLimit(key, limit, windowSeconds) {
  const { rows } = await query(
    `INSERT INTO rate_limits (key, count, reset_at)
     VALUES ($1, 1, now() + make_interval(secs => $2::int))
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.reset_at < now() THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at < now()
                       THEN now() + make_interval(secs => $2::int)
                       ELSE rate_limits.reset_at END
     RETURNING count`,
    [key, Math.max(1, Math.floor(Number(windowSeconds) || 60))]
  );

  if (Number(rows[0]?.count || 0) > limit) {
    throw new AuthError('Too many attempts. Please try again in a few minutes.', 429);
  }
}

/* ------------------------------------------------------------------ */
/* Authorisation guards                                                */
/* ------------------------------------------------------------------ */

export async function requireCustomer(req) {
  const session = await getSession(req);
  if (!session || !session.user_id || session.role !== 'customer') {
    throw new AuthError('Please sign in to continue.', 401);
  }
  return session;
}

export async function requireAdmin(req) {
  const session = await getSession(req);
  if (!session || session.role !== 'admin') {
    throw new AuthError('Owner access required.', 403);
  }
  return session;
}
