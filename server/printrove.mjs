/**
 * Printrove Custom API Integration Service (v2)
 *
 * Built against Printrove's official Custom API specification:
 *   Base URL: https://api.printrove.com/api (paths under /external/*)
 *
 * Features:
 * - Dynamic token loading + Postgres-persisted token rotation (/external/token/refresh)
 * - Automatic retry on 401 TOKEN_EXPIRED, 429 RATE_LIMIT_EXCEEDED, and transient 5xx
 * - Full paginated catalog & design sync persisted to Postgres (`printrove_products`)
 * - Server-side variant/price resolution for tamper-proof Razorpay checkout
 * - Shopify sync bridge (via Printrove Store Connect Push or Shopify Admin GraphQL)
 * - Atomic, idempotent order submission (`POST /external/orders` + Idempotency-Key)
 * - Order status & courier tracking synchronization + signed webhook handling
 */

import crypto from 'node:crypto';
import { ensureSchema, getPool, isDatabaseConfigured, query } from './db.mjs';
import { assertPaymentSchemaReady } from './paymentSchema.mjs';
import {
  isShopifyAdminConfigured,
  syncOrderToShopifyAdmin,
  syncPrintroveProductToShopifyAdmin,
} from './shopify.mjs';

const DEFAULT_PRINTROVE_API_URL = 'https://api.printrove.com/api';
const MEMORY_CACHE_TTL_MS = 30 * 1000;
const DB_STALE_TTL_MS = 60 * 1000;
const TOKEN_REFRESH_LEAD_MS = 7 * 24 * 60 * 60 * 1000; // Refresh proactively 7 days before expiry
const ORDER_SYNC_STALE_MS = 2 * 60 * 1000;

let cachedProducts = null;
let lastFetchTime = 0;
let memoryTokenState = null;
let refreshPromise = null;
let catalogSyncPromise = null;
const catalogChangeListeners = new Set();

export function onPrintroveCatalogChange(listener) {
  if (typeof listener !== 'function') return () => {};
  catalogChangeListeners.add(listener);
  return () => {
    catalogChangeListeners.delete(listener);
  };
}

export function invalidatePrintroveMemoryCache() {
  cachedProducts = null;
  lastFetchTime = 0;
  for (const listener of catalogChangeListeners) {
    try {
      listener();
    } catch {
      /* ignore listener errors */
    }
  }
}

function getBaseUrl() {
  const configured = String(process.env.PRINTROVE_API_URL || DEFAULT_PRINTROVE_API_URL).trim();
  return configured.replace(/\/+$/, '');
}

export class PrintroveConfigError extends Error {
  constructor(
    message = 'Printrove API credentials are not configured. Set PRINTROVE_API_TOKEN (or PRINTROVE_EMAIL and PRINTROVE_PASSWORD) on the server.'
  ) {
    super(message);
    this.name = 'PrintroveConfigError';
    this.status = 503;
    this.code = 'PRINTROVE_NOT_CONFIGURED';
  }
}

export class PrintroveApiError extends Error {
  constructor(message, status = 502, errorCode = 'PRINTROVE_ERROR', details = null) {
    super(message);
    this.name = 'PrintroveApiError';
    this.status = status;
    this.errorCode = errorCode;
    this.code = errorCode;
    this.details = details;
    this.retryable =
      status === 429 ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      errorCode === 'SERVICE_UNAVAILABLE' ||
      errorCode === 'RATE_LIMIT_EXCEEDED';
  }
}

export class PrintroveSyncInProgressError extends Error {
  constructor() {
    super('A Printrove catalog sync is already running. Try again after it finishes.');
    this.name = 'PrintroveSyncInProgressError';
    this.status = 409;
    this.code = 'PRINTROVE_SYNC_IN_PROGRESS';
  }
}

/* ------------------------------------------------------------------ */
/* JWT & Token Lifecycle Management                                    */
/* ------------------------------------------------------------------ */

export function decodeJwtClaims(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function getEnvTokenSeed() {
  const accessToken = String(process.env.PRINTROVE_API_TOKEN || '').trim();
  const refreshToken = String(process.env.PRINTROVE_REFRESH_TOKEN || '').trim();
  const merchantId = String(process.env.PRINTROVE_MERCHANT_ID || '').trim();
  const claims = decodeJwtClaims(accessToken);
  const expiresAt = claims?.exp ? new Date(claims.exp * 1000) : null;
  const issuedAt = claims?.iat ? new Date(claims.iat * 1000) : null;
  const refreshClaims = decodeJwtClaims(refreshToken);
  const refreshExpiresAt = refreshClaims?.exp ? new Date(refreshClaims.exp * 1000) : null;

  return {
    accessToken,
    refreshToken,
    merchantId: merchantId || (claims?.merchantId ? String(claims.merchantId) : ''),
    expiresAt,
    issuedAt,
    refreshExpiresAt,
  };
}

export function isPrintroveConfigured() {
  const envSeed = getEnvTokenSeed();
  const hasLoginCreds = Boolean(
    String(process.env.PRINTROVE_EMAIL || '').trim() &&
      String(process.env.PRINTROVE_PASSWORD || '').trim()
  );
  return Boolean(envSeed.accessToken || envSeed.refreshToken || hasLoginCreds);
}

async function loadTokenState() {
  const envSeed = getEnvTokenSeed();

  if (isDatabaseConfigured()) {
    try {
      const { rows } = await query(
        `SELECT access_token, refresh_token, expires_at, refresh_expires_at, merchant_id, updated_at
         FROM integration_tokens
         WHERE provider = 'printrove'
         LIMIT 1`
      );
      const dbRow = rows[0];
      if (dbRow?.access_token || dbRow?.refresh_token) {
        const dbIssued = decodeJwtClaims(dbRow.access_token)?.iat || 0;
        const envIssued = envSeed.issuedAt ? Math.floor(envSeed.issuedAt.getTime() / 1000) : 0;

        // If env has a strictly newer token (user rotated keys in env), seed DB from env.
        if (envSeed.accessToken && envIssued > dbIssued) {
          await saveTokenState(envSeed);
          memoryTokenState = envSeed;
          return envSeed;
        }

        const state = {
          accessToken: dbRow.access_token || envSeed.accessToken,
          refreshToken: dbRow.refresh_token || envSeed.refreshToken,
          merchantId: dbRow.merchant_id || envSeed.merchantId,
          expiresAt: dbRow.expires_at ? new Date(dbRow.expires_at) : envSeed.expiresAt,
          refreshExpiresAt: dbRow.refresh_expires_at
            ? new Date(dbRow.refresh_expires_at)
            : envSeed.refreshExpiresAt,
        };
        memoryTokenState = state;
        return state;
      }

      if (envSeed.accessToken || envSeed.refreshToken) {
        await saveTokenState(envSeed);
      }
    } catch (err) {
      console.warn('[Printrove] Failed reading persisted tokens from DB:', err?.message || err);
    }
  }

  if (memoryTokenState?.accessToken) {
    const memIssued = decodeJwtClaims(memoryTokenState.accessToken)?.iat || 0;
    const envIssued = envSeed.issuedAt ? Math.floor(envSeed.issuedAt.getTime() / 1000) : 0;
    if (envSeed.accessToken && envIssued > memIssued) {
      memoryTokenState = envSeed;
    }
    return memoryTokenState;
  }

  memoryTokenState = envSeed;
  return envSeed;
}

async function saveTokenState(state) {
  memoryTokenState = {
    accessToken: state.accessToken || '',
    refreshToken: state.refreshToken || '',
    merchantId: state.merchantId || '',
    expiresAt: state.expiresAt || null,
    refreshExpiresAt: state.refreshExpiresAt || null,
  };

  if (state.accessToken) process.env.PRINTROVE_API_TOKEN = state.accessToken;
  if (state.refreshToken) process.env.PRINTROVE_REFRESH_TOKEN = state.refreshToken;

  if (!isDatabaseConfigured()) return;

  try {
    await query(
      `INSERT INTO integration_tokens
         (provider, access_token, refresh_token, expires_at, refresh_expires_at, merchant_id, updated_at)
       VALUES ('printrove', $1, $2, $3, $4, $5, now())
       ON CONFLICT (provider) DO UPDATE SET
         access_token = EXCLUDED.access_token,
         refresh_token = COALESCE(NULLIF(EXCLUDED.refresh_token, ''), integration_tokens.refresh_token),
         expires_at = EXCLUDED.expires_at,
         refresh_expires_at = COALESCE(EXCLUDED.refresh_expires_at, integration_tokens.refresh_expires_at),
         merchant_id = COALESCE(NULLIF(EXCLUDED.merchant_id, ''), integration_tokens.merchant_id),
         updated_at = now()`,
      [
        state.accessToken || null,
        state.refreshToken || null,
        state.expiresAt ? new Date(state.expiresAt) : null,
        state.refreshExpiresAt ? new Date(state.refreshExpiresAt) : null,
        state.merchantId || null,
      ]
    );
  } catch (err) {
    console.warn('[Printrove] Could not persist refreshed token to DB:', err?.message || err);
  }
}

function isTokenExpiringSoon(accessToken, expiresAt) {
  if (!accessToken) return true;
  const claims = decodeJwtClaims(accessToken);
  const expMs = claims?.exp ? claims.exp * 1000 : expiresAt ? new Date(expiresAt).getTime() : 0;
  if (!expMs) return false;
  return Date.now() >= expMs - TOKEN_REFRESH_LEAD_MS;
}

/**
 * Exchanges merchant email & password for a fresh access + refresh token pair.
 * Only used when PRINTROVE_EMAIL and PRINTROVE_PASSWORD are configured.
 */
export async function loginPrintroveWithCredentials({ fetchImpl = fetch } = {}) {
  const email = String(process.env.PRINTROVE_EMAIL || '').trim();
  const password = String(process.env.PRINTROVE_PASSWORD || '').trim();

  if (!email || !password) {
    throw new PrintroveConfigError(
      'Printrove token is missing or expired and PRINTROVE_EMAIL / PRINTROVE_PASSWORD are not set.'
    );
  }

  const resp = await fetchImpl(`${getBaseUrl()}/external/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'TrevoriStorefront/2.0',
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data?.access_token) {
    throw new PrintroveApiError(
      data?.message || `Printrove authentication failed (${resp.status}).`,
      resp.status,
      data?.error_code || 'INVALID_CREDENTIALS',
      data
    );
  }

  const claims = decodeJwtClaims(data.access_token);
  const nextState = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    merchantId: claims?.merchantId ? String(claims.merchantId) : String(process.env.PRINTROVE_MERCHANT_ID || ''),
    expiresAt: data.expires_at ? new Date(data.expires_at) : null,
    refreshExpiresAt: data.refresh_expires_at ? new Date(data.refresh_expires_at) : null,
  };

  await saveTokenState(nextState);
  return nextState;
}

/**
 * Refreshes the Printrove bearer token using POST /external/token/refresh.
 * Uses a single-flight lock so concurrent requests never race with rotating refresh tokens.
 */
export async function refreshPrintroveToken({ fetchImpl = fetch, force = false } = {}) {
  if (refreshPromise && !force) {
    return refreshPromise;
  }

  const run = async () => {
    const state = await loadTokenState();
    const refreshToken = state?.refreshToken || String(process.env.PRINTROVE_REFRESH_TOKEN || '').trim();

    if (!refreshToken) {
      return await loginPrintroveWithCredentials({ fetchImpl });
    }

    const resp = await fetchImpl(`${getBaseUrl()}/external/token/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'TrevoriStorefront/2.0',
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(15_000),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.access_token) {
      // Fallback to credential login if configured.
      if (process.env.PRINTROVE_EMAIL && process.env.PRINTROVE_PASSWORD) {
        return await loginPrintroveWithCredentials({ fetchImpl });
      }
      throw new PrintroveApiError(
        data?.message || `Printrove token refresh failed (${resp.status}).`,
        resp.status,
        data?.error_code || 'TOKEN_REFRESH_FAILED',
        data
      );
    }

    const claims = decodeJwtClaims(data.access_token);
    const nextState = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      merchantId: claims?.merchantId ? String(claims.merchantId) : state?.merchantId || '',
      expiresAt: data.expires_at ? new Date(data.expires_at) : null,
      refreshExpiresAt: data.refresh_expires_at ? new Date(data.refresh_expires_at) : state?.refreshExpiresAt || null,
    };

    await saveTokenState(nextState);
    return nextState;
  };

  refreshPromise = run().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

export async function getValidPrintroveToken({ tokenOverride, fetchImpl = fetch } = {}) {
  if (tokenOverride && String(tokenOverride).trim()) {
    return String(tokenOverride).trim();
  }

  const state = await loadTokenState();
  if (!state?.accessToken && !state?.refreshToken) {
    if (process.env.PRINTROVE_EMAIL && process.env.PRINTROVE_PASSWORD) {
      const fresh = await loginPrintroveWithCredentials({ fetchImpl });
      return fresh.accessToken;
    }
    throw new PrintroveConfigError();
  }

  if (!state.accessToken || isTokenExpiringSoon(state.accessToken, state.expiresAt)) {
    try {
      const refreshed = await refreshPrintroveToken({ fetchImpl });
      return refreshed.accessToken;
    } catch (err) {
      // If token is still unexpired right now, continue using it while logging the warning.
      const claims = decodeJwtClaims(state.accessToken);
      if (state.accessToken && claims?.exp && Date.now() < claims.exp * 1000) {
        console.warn('[Printrove] Proactive refresh failed; using active token:', err?.message || err);
        return state.accessToken;
      }
      throw err;
    }
  }

  return state.accessToken;
}

/* ------------------------------------------------------------------ */
/* Core HTTP Request Helper with Auth Refresh & Retry                  */
/* ------------------------------------------------------------------ */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function printroveRequest(
  path,
  {
    method = 'GET',
    body,
    headers = {},
    tokenOverride,
    requireAuth = true,
    idempotencyKey,
    timeoutMs = 15_000,
    maxRetries = 2,
    fetchImpl = fetch,
  } = {}
) {
  const url = `${getBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`;
  let attemptedAuthRefresh = false;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const reqHeaders = {
      Accept: 'application/json',
      'User-Agent': 'TrevoriStorefront/2.0',
      ...headers,
    };

    if (body !== undefined && !isFormData && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (idempotencyKey) {
      reqHeaders['Idempotency-Key'] = String(idempotencyKey);
    }
    if (requireAuth) {
      const token = await getValidPrintroveToken({ tokenOverride, fetchImpl });
      reqHeaders.Authorization = `Bearer ${token}`;
    }

    let resp;
    try {
      resp = await fetchImpl(url, {
        method,
        headers: reqHeaders,
        body:
          body !== undefined
            ? isFormData || typeof body === 'string'
              ? body
              : JSON.stringify(body)
            : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (attempt < maxRetries) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
      throw new PrintroveApiError(
        `Could not reach Printrove (${err?.message || 'network timeout'}).`,
        503,
        'SERVICE_UNAVAILABLE'
      );
    }

    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }

    if (resp.ok) {
      return {
        status: resp.status,
        data: json,
        headers: resp.headers,
      };
    }

    const errorCode = json?.error_code || (resp.status === 401 ? 'TOKEN_EXPIRED' : 'PRINTROVE_ERROR');
    const message = json?.message || `Printrove API returned HTTP ${resp.status}`;

    // Handle 401 by refreshing once (unless a manual token override was passed).
    if (resp.status === 401 && requireAuth && !tokenOverride && !attemptedAuthRefresh) {
      attemptedAuthRefresh = true;
      await refreshPrintroveToken({ fetchImpl, force: true });
      continue;
    }

    const shouldRetry =
      attempt < maxRetries &&
      (resp.status === 429 || resp.status === 502 || resp.status === 503 || resp.status === 504);

    if (shouldRetry) {
      const retryAfterSec = Number(resp.headers?.get?.('retry-after'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(5000, retryAfterSec * 1000)
          : 400 * 2 ** attempt;
      await sleep(waitMs);
      continue;
    }

    throw new PrintroveApiError(message, resp.status, errorCode, json);
  }

  throw new PrintroveApiError('Printrove request failed after retries.', 503, 'SERVICE_UNAVAILABLE');
}

/* ------------------------------------------------------------------ */
/* Normalization & Mapping                                             */
/* ------------------------------------------------------------------ */

function mapPrintroveCategory(categoryName, productName) {
  const text = `${categoryName || ''} ${productName || ''}`.toLowerCase();
  if (text.includes('hoodie')) return 'Hoodies';
  if (text.includes('sweatshirt') || text.includes('fleece')) return 'Sweatshirts';
  if (text.includes('pant') || text.includes('cargo') || text.includes('trouser') || text.includes('jogger')) {
    return 'Pants';
  }
  if (text.includes('jacket') || text.includes('bomber')) return 'Jackets';
  if (
    text.includes('case') ||
    text.includes('cover') ||
    text.includes('mug') ||
    text.includes('bottle') ||
    text.includes('coaster') ||
    text.includes('tote') ||
    text.includes('cap')
  ) {
    return 'Accessories';
  }
  if (text.includes('oversized') || text.includes('overshized')) return 'Oversized Tees';
  if (text.includes('t-shirt') || text.includes('tee') || text.includes('shirt')) return 'T-Shirts';
  return 'Oversized Tees';
}

function mapPrintroveGender(categoryName, productName) {
  const cat = `${categoryName || ''} ${productName || ''}`.toLowerCase();
  if (cat.includes("women's") || cat.includes('cropped')) return 'Women';
  if (cat.includes("men's")) return 'Men';
  return 'Unisex';
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<li[^>]*>/gi, ' • ')
    .replace(/<\/?(p|div|br|ul|ol|li)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractGsmFromDescription(description) {
  const match = String(description || '').match(/(\d{3})\s*GSM/i);
  if (match) {
    const gsm = Number(match[1]);
    if (Number.isFinite(gsm) && gsm >= 100 && gsm <= 600) return gsm;
  }
  return 240;
}

const DEFAULT_PRINTROVE_SETTINGS = {
  id: 'default',
  pricing_mode: 'markup_multiplier',
  markup_multiplier: 2.5,
  fixed_margin_inr: 500,
  round_to_99: true,
  shipping_buffer_inr: 0,
  auto_publish_complete: true,
  poll_interval_seconds: 120,
  last_product_sync_at: null,
  last_product_sync_status: null,
  last_product_sync_error: null,
  last_order_sync_at: null,
  last_order_sync_status: null,
  last_order_sync_error: null,
};

function normalizeSettingsRow(row = {}) {
  return {
    id: row.id || 'default',
    pricingMode: row.pricing_mode || 'markup_multiplier',
    pricing_mode: row.pricing_mode || 'markup_multiplier',
    markupMultiplier: Number(row.markup_multiplier ?? 2.5),
    markup_multiplier: Number(row.markup_multiplier ?? 2.5),
    fixedMarginINR: Number(row.fixed_margin_inr ?? 500),
    fixed_margin_inr: Number(row.fixed_margin_inr ?? 500),
    roundTo99: row.round_to_99 !== false,
    round_to_99: row.round_to_99 !== false,
    shippingBufferINR: Number(row.shipping_buffer_inr ?? 0),
    shipping_buffer_inr: Number(row.shipping_buffer_inr ?? 0),
    autoPublishComplete: row.auto_publish_complete !== false,
    auto_publish_complete: row.auto_publish_complete !== false,
    pollIntervalSeconds: Math.max(30, Math.min(3600, Number(row.poll_interval_seconds ?? 120))),
    poll_interval_seconds: Math.max(30, Math.min(3600, Number(row.poll_interval_seconds ?? 120))),
    lastProductSyncAt: row.last_product_sync_at || null,
    lastProductSyncStatus: row.last_product_sync_status || null,
    lastProductSyncError: row.last_product_sync_error || null,
    lastOrderSyncAt: row.last_order_sync_at || null,
    lastOrderSyncStatus: row.last_order_sync_status || null,
    lastOrderSyncError: row.last_order_sync_error || null,
  };
}

export async function getPrintroveSettings() {
  if (!isDatabaseConfigured()) {
    return normalizeSettingsRow(DEFAULT_PRINTROVE_SETTINGS);
  }
  try {
    await ensureSchema();
    await query(`INSERT INTO printrove_settings (id) VALUES ('default') ON CONFLICT (id) DO NOTHING`);
    const { rows } = await query(`SELECT * FROM printrove_settings WHERE id = 'default' LIMIT 1`);
    return normalizeSettingsRow(rows[0] || DEFAULT_PRINTROVE_SETTINGS);
  } catch (err) {
    console.warn('[Printrove] Failed reading settings, using defaults:', err?.message || err);
    return normalizeSettingsRow(DEFAULT_PRINTROVE_SETTINGS);
  }
}

export async function updatePrintroveSettings(patch = {}, { resyncPricing = true, fetchImpl = fetch } = {}) {
  if (!isDatabaseConfigured()) {
    throw new PrintroveApiError('Database must be configured to persist Printrove settings.', 503, 'DB_NOT_CONFIGURED');
  }
  await ensureSchema();
  const current = await getPrintroveSettings();

  const allowedModes = new Set(['markup_multiplier', 'fixed_margin', 'variant_selling_price']);
  const pricingMode = allowedModes.has(String(patch.pricingMode || patch.pricing_mode || ''))
    ? String(patch.pricingMode || patch.pricing_mode)
    : current.pricing_mode;

  const markupMultiplierRaw = Number(patch.markupMultiplier ?? patch.markup_multiplier ?? current.markup_multiplier);
  const markupMultiplier = Number.isFinite(markupMultiplierRaw)
    ? Math.max(1.05, Math.min(10, Number(markupMultiplierRaw.toFixed(2))))
    : current.markup_multiplier;

  const fixedMarginRaw = Number(patch.fixedMarginINR ?? patch.fixed_margin_inr ?? current.fixed_margin_inr);
  const fixedMarginINR = Number.isFinite(fixedMarginRaw)
    ? Math.max(0, Math.min(50000, Math.round(fixedMarginRaw)))
    : current.fixed_margin_inr;

  const roundTo99 =
    typeof (patch.roundTo99 ?? patch.round_to_99) === 'boolean'
      ? Boolean(patch.roundTo99 ?? patch.round_to_99)
      : current.round_to_99;

  const shippingBufferRaw = Number(patch.shippingBufferINR ?? patch.shipping_buffer_inr ?? current.shipping_buffer_inr);
  const shippingBufferINR = Number.isFinite(shippingBufferRaw)
    ? Math.max(0, Math.min(2000, Math.round(shippingBufferRaw)))
    : current.shipping_buffer_inr;

  const autoPublishComplete =
    typeof (patch.autoPublishComplete ?? patch.auto_publish_complete) === 'boolean'
      ? Boolean(patch.autoPublishComplete ?? patch.auto_publish_complete)
      : current.auto_publish_complete;

  const pollRaw = Number(patch.pollIntervalSeconds ?? patch.poll_interval_seconds ?? current.poll_interval_seconds);
  const pollIntervalSeconds = Number.isFinite(pollRaw)
    ? Math.max(30, Math.min(3600, Math.round(pollRaw)))
    : current.poll_interval_seconds;

  const { rows } = await query(
    `UPDATE printrove_settings
     SET pricing_mode = $1,
         markup_multiplier = $2,
         fixed_margin_inr = $3,
         round_to_99 = $4,
         shipping_buffer_inr = $5,
         auto_publish_complete = $6,
         poll_interval_seconds = $7,
         updated_at = now()
     WHERE id = 'default'
     RETURNING *`,
    [
      pricingMode,
      markupMultiplier,
      fixedMarginINR,
      roundTo99,
      shippingBufferINR,
      autoPublishComplete,
      pollIntervalSeconds,
    ]
  );

  const updated = normalizeSettingsRow(rows[0] || DEFAULT_PRINTROVE_SETTINGS);
  invalidatePrintroveMemoryCache();

  if (resyncPricing && isPrintroveConfigured()) {
    await syncPrintroveCatalogToDb({ reason: 'settings_updated', fetchImpl }).catch(() => null);
  }

  return updated;
}

export function computeSafeRetailPriceINR({ variantSellingPrice, productTotalCost, settings = null, customPriceINR = null }) {
  const cost = Number.isFinite(Number(productTotalCost)) && Number(productTotalCost) > 0
    ? Number(productTotalCost)
    : 320;
  const minFloor = Math.ceil(cost);

  if (customPriceINR !== null && customPriceINR !== undefined && Number.isFinite(Number(customPriceINR)) && Number(customPriceINR) > 0) {
    return Math.max(Math.round(Number(customPriceINR)), minFloor);
  }

  const shippingBuffer = Math.max(0, Number(settings?.shipping_buffer_inr ?? settings?.shippingBufferINR ?? 0) || 0);
  const effectiveCost = cost + shippingBuffer;
  const mode = String(settings?.pricing_mode || settings?.pricingMode || 'markup_multiplier');
  const roundTo99 = settings ? (settings.round_to_99 ?? settings.roundTo99) !== false : true;
  const explicit = Number(variantSellingPrice);

  if (mode === 'variant_selling_price' && Number.isFinite(explicit) && explicit > effectiveCost * 1.05) {
    return Math.max(Math.round(explicit), minFloor);
  }

  // Backward compatibility when no explicit settings object is passed and merchant set selling price > 110% of cost.
  if (!settings && Number.isFinite(explicit) && explicit > effectiveCost * 1.1) {
    return Math.round(explicit);
  }

  let rawTarget;
  if (mode === 'fixed_margin') {
    const fixedMargin = Math.max(0, Number(settings?.fixed_margin_inr ?? settings?.fixedMarginINR ?? 500) || 0);
    rawTarget = effectiveCost + fixedMargin;
  } else {
    const multiplier = Math.max(1.05, Number(settings?.markup_multiplier ?? settings?.markupMultiplier ?? 2.5) || 2.5);
    rawTarget = effectiveCost * multiplier;
  }

  if (roundTo99) {
    let rounded = Math.max(499, Math.round(rawTarget / 100) * 100 - 1);
    while (rounded < Math.ceil(effectiveCost)) {
      rounded += 100;
    }
    return Math.max(rounded, minFloor);
  }

  return Math.max(499, Math.ceil(rawTarget), minFloor);
}

function extractDesignIds(fullProd) {
  const ids = new Set();
  const addId = (val) => {
    const num = Number(val);
    if (Number.isInteger(num) && num > 0) ids.add(num);
  };

  if (Array.isArray(fullProd?.designs)) {
    for (const d of fullProd.designs) {
      addId(typeof d === 'object' ? d?.id || d?.design_id : d);
    }
  }

  const positions = fullProd?.canvas_data?.positions;
  if (positions && typeof positions === 'object') {
    for (const side of Object.values(positions)) {
      if (side && typeof side === 'object') {
        addId(side.design_id ?? side.designId ?? side.id);
      }
    }
  }

  if (Array.isArray(fullProd?.variants)) {
    for (const v of fullProd.variants) {
      if (v?.design && typeof v.design === 'object') {
        addId(v.design.front?.id ?? v.design.front?.design_id);
        addId(v.design.back?.id ?? v.design.back?.design_id);
        addId(v.design.id ?? v.design.design_id);
      }
    }
  }

  return Array.from(ids);
}

export function mapPrintroveProduct(fullProd, contextOrMap = new Map()) {
  const ctx =
    contextOrMap instanceof Map
      ? { inventoryMap: contextOrMap }
      : contextOrMap || {};

  const inventoryMap = ctx.inventoryMap instanceof Map ? ctx.inventoryMap : new Map();
  const variantInventoryMap = ctx.variantInventoryMap instanceof Map ? ctx.variantInventoryMap : new Map();
  const parentDetailMap = ctx.parentDetailMap instanceof Map ? ctx.parentDetailMap : new Map();
  const categoryByParentMap = ctx.categoryByParentMap instanceof Map ? ctx.categoryByParentMap : new Map();
  const settings = ctx.settings || null;
  const existingRow = ctx.existingRow || null;

  const rawCost = parseFloat(fullProd.total_price || fullProd.base_price || '320');
  let primaryImg = fullProd.mockup?.front_mockup || null;
  let secondaryImg = fullProd.mockup?.back_mockup || null;

  const colorMap = new Map();
  const sizeSet = new Set();
  const formattedVariants = [];

  const catalogProductId = fullProd.product?.id ? Number(fullProd.product.id) : null;
  const categoryId =
    (fullProd.product?.category_id ? Number(fullProd.product.category_id) : null) ||
    (catalogProductId ? categoryByParentMap.get(catalogProductId) || null : null);
  const blankInventory = catalogProductId ? inventoryMap.get(catalogProductId) : undefined;
  // Unknown inventory must never be presented as confirmed available stock.
  const blankInStock = blankInventory?.in_stock === true;
  const customPriceOverride =
    existingRow?.custom_price_inr && Number(existingRow.custom_price_inr) > 0
      ? Number(existingRow.custom_price_inr)
      : null;

  if (Array.isArray(fullProd.variants)) {
    for (const v of fullProd.variants) {
      if (v.is_active === false) continue;

      const catalogVariantId = v.product?.id ? Number(v.product.id) : undefined;
      const variantInvKey = catalogProductId && catalogVariantId ? `${catalogProductId}:${catalogVariantId}` : '';
      const invVariant = variantInvKey ? variantInventoryMap.get(variantInvKey) : null;
      const catVariant = variantInvKey ? parentDetailMap.get(variantInvKey) : null;

      const colorName = v.color_normalized?.name || v.product?.color || catVariant?.color || 'Classic';
      const colorHex = v.color_normalized?.hex || catVariant?.color_code || '#171717';
      const sizeName = v.size_normalized || v.product?.size || catVariant?.size || 'L';

      if (!colorMap.has(colorName)) {
        colorMap.set(colorName, { name: colorName, hex: colorHex });
      }
      sizeSet.add(sizeName);

      if (!primaryImg && v.mockup?.front_mockup) primaryImg = v.mockup.front_mockup;
      if (!secondaryImg && v.mockup?.back_mockup) secondaryImg = v.mockup.back_mockup;

      let variantInStock = blankInStock;
      if (invVariant && typeof invVariant.in_stock === 'boolean') {
        variantInStock = invVariant.in_stock;
      } else if (catVariant?.stock_status) {
        variantInStock = ['in_stock', 'available', 'instock'].includes(
          String(catVariant.stock_status).toLowerCase()
        );
      }

      const variantRetail = computeSafeRetailPriceINR({
        variantSellingPrice: v.selling_price,
        productTotalCost: rawCost,
        settings,
        customPriceINR: customPriceOverride,
      });

      formattedVariants.push({
        id: String(v.id),
        templateVariantId: Number(v.id),
        catalogVariantId,
        color: colorName,
        size: sizeName,
        priceINR: variantRetail,
        costINR: Number.isFinite(rawCost) ? rawCost : undefined,
        available: v.is_active !== false && variantInStock,
        restockDate: invVariant?.restock_date || undefined,
        weightGrams: catVariant?.weight ? Number(catVariant.weight) : undefined,
        gstPercent: catVariant?.gst ? Number(catVariant.gst) : undefined,
        mockupFront: v.mockup?.front_mockup || undefined,
        mockupBack: v.mockup?.back_mockup || undefined,
        sku: v.sku || undefined,
      });
    }
  }

  const colors =
    colorMap.size > 0
      ? Array.from(colorMap.values())
      : [
          { name: 'Ivory', hex: '#fffff0' },
          { name: 'Black', hex: '#202020' },
          { name: 'Ash Grey', hex: '#c9c9c9' },
        ];

  const sizeOrder = ['XS', 'S', 'M', 'L', 'XL', '2XL', 'XXL', '3XL', '4XL'];
  const sortedSizes = Array.from(sizeSet).sort((a, b) => {
    const idxA = sizeOrder.indexOf(a.toUpperCase());
    const idxB = sizeOrder.indexOf(b.toUpperCase());
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });

  const sizes = sortedSizes.length > 0 ? sortedSizes : ['XS', 'S', 'M', 'L', 'XL', '2XL'];
  const variantPrices = formattedVariants.map((v) => v.priceINR).filter((p) => Number.isFinite(p) && p > 0);
  const retailPriceINR = variantPrices.length
    ? Math.min(...variantPrices)
    : computeSafeRetailPriceINR({ productTotalCost: rawCost, settings, customPriceINR: customPriceOverride });

  const sourceName = String(fullProd.name || 'Custom Atelier Garment')
    .replace(/overshized/gi, 'Oversized')
    .trim();
  const displayName = existingRow?.custom_title ? String(existingRow.custom_title).trim() : sourceName;

  const rawDescHtml = fullProd.product?.description || '';
  const cleanDesc = stripHtml(rawDescHtml);
  const gsm = extractGsmFromDescription(cleanDesc);
  const availableVariants = formattedVariants.filter((v) => v.available !== false);
  const availableVariantCount = availableVariants.length;
  const totalVariantCount = formattedVariants.length;
  const hasAvailableVariant = availableVariantCount > 0;
  const hasRealMockup = Boolean(primaryImg || secondaryImg);

  const attentionReasons = [];
  if (!hasRealMockup) attentionReasons.push('Missing Printrove mockup image');
  if (totalVariantCount === 0) attentionReasons.push('No active variants in Printrove');
  if (totalVariantCount > 0 && !hasAvailableVariant) {
    attentionReasons.push('All Printrove variants currently out of stock');
  } else if (totalVariantCount > 0 && availableVariantCount < totalVariantCount) {
    attentionReasons.push(`${totalVariantCount - availableVariantCount} of ${totalVariantCount} variants out of stock`);
  }

  const isComplete = hasRealMockup && totalVariantCount > 0 && retailPriceINR > 0;
  const autoPublish = settings ? settings.auto_publish_complete !== false : true;
  const sourceStatus = String(
    fullProd.publication_status ?? fullProd.status ?? fullProd.store_status ?? ''
  ).trim().toLowerCase();
  const sourceIsArchived =
    fullProd.is_active === false || Boolean(fullProd.deleted_at) ||
    ['archived', 'deleted', 'inactive'].includes(sourceStatus);
  const sourceIsUnpublished = ['draft', 'unpublished', 'pending'].includes(sourceStatus);
  let publicationStatus = existingRow?.publication_status || null;
  if (!publicationStatus || (existingRow?.discontinued_at && publicationStatus === 'archived')) {
    publicationStatus = isComplete && hasAvailableVariant && autoPublish ? 'published' : 'draft';
  }
  if (sourceIsArchived) publicationStatus = 'archived';
  else if (sourceIsUnpublished) publicationStatus = 'draft';
  if (!isComplete && publicationStatus === 'published') {
    publicationStatus = 'draft';
  }

  const designIds = extractDesignIds(fullProd);
  const shopifyVariantMap =
    existingRow?.shopify_variant_map && typeof existingRow.shopify_variant_map === 'object'
      ? existingRow.shopify_variant_map
      : undefined;

  return {
    id: `printrove-${fullProd.id}`,
    printroveProductId: Number(fullProd.id),
    printroveCatalogProductId: catalogProductId || undefined,
    printroveCategoryId: categoryId || undefined,
    designIds,
    printType: fullProd.print_type || null,
    basePriceCost: fullProd.base_price ? Number(fullProd.base_price) : undefined,
    printCost: fullProd.print_cost ? Number(fullProd.print_cost) : undefined,
    totalCost: Number.isFinite(rawCost) ? rawCost : undefined,
    source: 'printrove',
    name: displayName,
    sourceName,
    category: mapPrintroveCategory(fullProd.product?.category, sourceName),
    gender: mapPrintroveGender(fullProd.product?.category, sourceName),
    priceINR: retailPriceINR,
    gsm,
    images: {
      primary:
        primaryImg ||
        'https://cdn.printrove.com/catalog/products/1440/dielines/956/9cc9ad60-9102-4308-808f-32dcfc921c4e-T1440_Front.png',
      secondary: secondaryImg || primaryImg,
      detail: primaryImg,
    },
    colors,
    sizes,
    fabric: '100% Super-Combed Bio-Washed Cotton (Printrove Atelier)',
    fitDescription:
      cleanDesc ||
      'Generous architectural silhouette crafted on-demand with sustainable water-based inks.',
    descriptionHtml: rawDescHtml || undefined,
    modelMeasurements: 'Printed & fulfilled on-demand by Printrove India.',
    seoTitle: existingRow?.custom_seo_title || undefined,
    seoDescription: existingRow?.custom_seo_description || undefined,
    isFeatured: Boolean(existingRow?.is_featured),
    sortOrder: Number(existingRow?.sort_order ?? 0),
    isNewArrival: true,
    isBestSeller: Boolean(existingRow?.is_featured ?? true),
    inStock: hasAvailableVariant,
    stockCount: availableVariantCount,
    availableVariantCount,
    totalVariantCount,
    isComplete,
    publicationStatus,
    attentionReason: attentionReasons.length ? attentionReasons.join(' • ') : undefined,
    shopifyProductId: existingRow?.shopify_product_id || undefined,
    onlineStoreUrl: existingRow?.shopify_product_url || undefined,
    shopifyVariantMap,
    occasion: ['streetwear', 'casual', 'editorial', 'daily'],
    styleTags: ['Printrove Drop', 'Custom Atelier', `${gsm} GSM`, fullProd.print_type || 'On-Demand'].filter(Boolean),
    variants: formattedVariants,
    sourceUpdatedAt: fullProd.updated_at || null,
    sourceHash: crypto.createHash('sha256').update(JSON.stringify(fullProd)).digest('hex'),
  };
}

async function runWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;

  async function worker() {
    while (idx < items.length) {
      const current = idx;
      idx += 1;
      results[current] = await fn(items[current], current);
    }
  }

  const count = Math.min(Math.max(1, limit), items.length || 1);
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

export async function fetchCompletePrintroveProductDetails(summaries, fetchDetails, concurrency = 4) {
  return await runWithConcurrency(summaries, concurrency, async (summary) => {
    const detail = await fetchDetails(summary);
    if (!detail || Number(detail.id) !== Number(summary.id)) {
      throw new PrintroveApiError(
        `Printrove returned incomplete details for product ${summary.id}. The previous catalog was left unchanged.`,
        502,
        'INCOMPLETE_PRODUCT_DETAILS'
      );
    }
    return detail;
  });
}

export function validatePrintroveProductSummaries(products) {
  const ids = products.map((product) => Number(product?.id));
  if (ids.some((id) => !Number.isInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
    throw new PrintroveApiError(
      'Printrove returned missing or duplicate product IDs. The previous catalog was left unchanged.',
      502,
      'INVALID_PRODUCT_IDENTIFIERS'
    );
  }
}

function fingerprintPrintroveSummary(summary, inventory) {
  const hasSnapshotFields = Object.keys(summary || {}).some((key) =>
    !['id', 'product_id', 'productId'].includes(key)
  );
  if (!hasSnapshotFields) return null;
  return crypto.createHash('sha256').update(JSON.stringify({ summary, inventory: inventory || null })).digest('hex');
}

async function logSyncEvent(syncType, status, summary, errorMessage = null) {
  if (!isDatabaseConfigured()) return;
  try {
    const id = `psync_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    await query(
      `INSERT INTO printrove_sync_logs (id, sync_type, status, summary, error_message)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, syncType, status, JSON.stringify(summary || {}), errorMessage ? String(errorMessage).slice(0, 1000) : null]
    );
  } catch (err) {
    console.warn('[Printrove] Failed to write sync log:', err?.message || err);
  }
}

/* ------------------------------------------------------------------ */
/* Catalog, Inventory & Design Library Synchronization                 */
/* ------------------------------------------------------------------ */

export async function fetchAllPaginated(pathBuilder, arrayKey, { tokenOverride, fetchImpl = fetch } = {}) {
  const all = [];
  let page = 1;
  let lastPage = 1;

  do {
    const { data } = await printroveRequest(pathBuilder(page), { tokenOverride, fetchImpl });
    if (!data || !Array.isArray(data[arrayKey])) {
      throw new PrintroveApiError(
        `Printrove returned an incomplete ${arrayKey} page. The previous catalog was left unchanged.`,
        502,
        'INCOMPLETE_CATALOG_RESPONSE'
      );
    }
    const items = data[arrayKey];
    all.push(...items);
    const reportedLastPage = data?.meta?.last_page;
    if (!Number.isInteger(Number(reportedLastPage)) || Number(reportedLastPage) < page) {
      throw new PrintroveApiError(
        `Printrove returned invalid pagination metadata for ${arrayKey}. The previous catalog was left unchanged.`,
        502,
        'INCOMPLETE_CATALOG_RESPONSE'
      );
    }
    lastPage = Number(reportedLastPage);
    if (lastPage > 50) {
      throw new PrintroveApiError(
        `Printrove reported more than 50 pages for ${arrayKey}; refusing to sync a partial catalog.`,
        502,
        'CATALOG_PAGE_LIMIT_EXCEEDED'
      );
    }
    page += 1;
  } while (page <= lastPage);

  return all;
}

let cachedCategoryByParentMap = null;
let cachedCategoryByParentFetchedAt = 0;
const CATEGORY_MAP_TTL_MS = 10 * 60 * 1000;

export function mergeTrevoriRowIntoProduct(basePayload = {}, row = null) {
  if (!row) return basePayload;
  const payload = { ...(basePayload || {}) };
  const cost = Number(row.total_price ?? payload.totalCost ?? payload.basePriceCost ?? 320);

  if (row.custom_title && String(row.custom_title).trim()) {
    payload.sourceName = payload.sourceName || payload.name;
    payload.name = String(row.custom_title).trim();
  }
  if (row.custom_price_inr && Number(row.custom_price_inr) > 0) {
    const safeCustom = Math.max(Math.round(Number(row.custom_price_inr)), Math.ceil(cost > 0 ? cost : 320));
    payload.priceINR = safeCustom;
    if (Array.isArray(payload.variants)) {
      payload.variants = payload.variants.map((v) => ({
        ...v,
        priceINR: safeCustom,
      }));
    }
  }
  if (row.custom_seo_title) payload.seoTitle = row.custom_seo_title;
  if (row.custom_seo_description) payload.seoDescription = row.custom_seo_description;
  if (typeof row.is_featured === 'boolean') {
    payload.isFeatured = row.is_featured;
    payload.isBestSeller = row.is_featured;
  }
  if (Number.isFinite(Number(row.sort_order))) payload.sortOrder = Number(row.sort_order);
  if (row.publication_status) payload.publicationStatus = row.publication_status;
  if (typeof row.is_complete === 'boolean') payload.isComplete = row.is_complete;
  if (row.attention_reason !== undefined) payload.attentionReason = row.attention_reason || undefined;
  if (typeof row.in_stock === 'boolean') payload.inStock = row.in_stock;
  if (Number.isFinite(Number(row.stock_count))) payload.stockCount = Number(row.stock_count);
  if (row.shopify_product_id) payload.shopifyProductId = row.shopify_product_id;
  if (row.shopify_product_url) payload.onlineStoreUrl = row.shopify_product_url;
  if (row.shopify_variant_map && typeof row.shopify_variant_map === 'object') {
    payload.shopifyVariantMap = row.shopify_variant_map;
  }
  if (row.shopify_push_status) payload.shopifyPushStatus = row.shopify_push_status;
  if (row.shopify_sync_error) payload.shopifySyncError = row.shopify_sync_error;
  if (typeof row.is_active === 'boolean') payload.isActive = row.is_active;
  if (row.discontinued_at) payload.discontinuedAt = row.discontinued_at;
  if (row.synced_at) payload.syncedAt = row.synced_at;
  return payload;
}

async function resolveCategoryByParentMap({ tokenOverride, fetchImpl = fetch } = {}) {
  const now = Date.now();
  if (cachedCategoryByParentMap && now - cachedCategoryByParentFetchedAt < CATEGORY_MAP_TTL_MS) {
    return cachedCategoryByParentMap;
  }

  const map = new Map();
  try {
    const { data } = await printroveRequest('/external/categories', { tokenOverride, fetchImpl });
    const categories = Array.isArray(data?.categories) ? data.categories : [];
    await runWithConcurrency(categories, 4, async (cat) => {
      if (!cat?.id) return;
      const detail = await printroveRequest(`/external/categories/${cat.id}`, {
        tokenOverride,
        fetchImpl,
      }).catch(() => null);
      const products = Array.isArray(detail?.data?.products)
        ? detail.data.products
        : Array.isArray(detail?.data?.category?.products)
          ? detail.data.category.products
          : [];
      for (const p of products) {
        if (p?.id) map.set(Number(p.id), Number(cat.id));
      }
    });
    if (map.size > 0) {
      cachedCategoryByParentMap = map;
      cachedCategoryByParentFetchedAt = now;
    }
  } catch (err) {
    console.warn('[Printrove] Failed resolving category-to-parent map:', err?.message || err);
  }
  return map;
}

async function persistDesignsToDb(designs = [], products = [], queryImpl = query) {
  if (!isDatabaseConfigured() || !Array.isArray(designs) || designs.length === 0) return;
  await ensureSchema();

  const linkedMap = new Map();
  for (const prod of products) {
    for (const dId of prod.designIds || []) {
      const key = Number(dId);
      if (!linkedMap.has(key)) linkedMap.set(key, []);
      linkedMap.get(key).push(prod.id);
    }
  }

  for (const d of designs) {
    const id = Number(d.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    const linked = linkedMap.get(id) || [];
    await queryImpl(
      `INSERT INTO printrove_designs
         (id, name, width, height, extension, original_url, thumbnail_url, linked_product_ids, raw_payload, synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         width = EXCLUDED.width,
         height = EXCLUDED.height,
         extension = EXCLUDED.extension,
         original_url = EXCLUDED.original_url,
         thumbnail_url = EXCLUDED.thumbnail_url,
         linked_product_ids = EXCLUDED.linked_product_ids,
         raw_payload = EXCLUDED.raw_payload,
         synced_at = now()`,
      [
        id,
        String(d.name || `Design #${id}`),
        d.width ? Number(d.width) : null,
        d.height ? Number(d.height) : null,
        d.extension || null,
        d.original_url || d.url || null,
        d.thumbnail_url || d.preview_url || d.original_url || null,
        JSON.stringify(linked),
        JSON.stringify(d),
      ]
    );
  }
}

export async function fetchPrintroveDesigns(token, { fetchImpl = fetch } = {}) {
  if (!token && !isPrintroveConfigured()) return [];
  try {
    const designs = await fetchAllPaginated(
      (page) => `/external/designs?page=${page}&per_page=20`,
      'designs',
      { tokenOverride: token, fetchImpl }
    );
    if (designs.length > 0 && isDatabaseConfigured()) {
      const existingProds = await query(`SELECT id, design_ids FROM printrove_products WHERE is_active = true`).catch(() => ({ rows: [] }));
      const mapped = existingProds.rows.map((r) => ({ id: r.id, designIds: Array.isArray(r.design_ids) ? r.design_ids : [] }));
      await persistDesignsToDb(designs, mapped).catch(() => {});
    }
    return designs;
  } catch (err) {
    console.error('[Printrove API] Error fetching designs:', err?.message || err);
    return [];
  }
}

async function upsertMappedProductToDb(product, existingRow = null, queryImpl = query) {
  const result = await queryImpl(
    `INSERT INTO printrove_products (
       id, printrove_product_id, parent_product_id, category_id,
       name, category, gender, price_inr,
       base_price, print_cost, total_price, print_type, description,
       mockup, variants, product_payload, design_ids,
       publication_status, is_complete, attention_reason, in_stock, stock_count,
       is_active, discontinued_at, source_updated_at, synced_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, true, null, $23, now())
     ON CONFLICT (id) DO UPDATE SET
       parent_product_id = EXCLUDED.parent_product_id,
       category_id = COALESCE(EXCLUDED.category_id, printrove_products.category_id),
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       gender = EXCLUDED.gender,
       price_inr = EXCLUDED.price_inr,
       base_price = EXCLUDED.base_price,
       print_cost = EXCLUDED.print_cost,
       total_price = EXCLUDED.total_price,
       print_type = EXCLUDED.print_type,
       description = EXCLUDED.description,
       mockup = EXCLUDED.mockup,
       variants = EXCLUDED.variants,
       product_payload = EXCLUDED.product_payload,
       design_ids = EXCLUDED.design_ids,
       publication_status = CASE
         WHEN NOT EXCLUDED.is_complete THEN 'draft'
         WHEN printrove_products.discontinued_at IS NOT NULL AND printrove_products.publication_status = 'archived' THEN EXCLUDED.publication_status
         ELSE printrove_products.publication_status
       END,
       is_complete = EXCLUDED.is_complete,
       attention_reason = EXCLUDED.attention_reason,
       in_stock = EXCLUDED.in_stock,
       stock_count = EXCLUDED.stock_count,
       is_active = true,
       discontinued_at = null,
       source_updated_at = EXCLUDED.source_updated_at,
       synced_at = now()
     RETURNING *`,
    [
      product.id,
      product.printroveProductId,
      product.printroveCatalogProductId ?? null,
      product.printroveCategoryId ?? null,
      product.sourceName || product.name,
      product.category,
      product.gender,
      product.priceINR,
      product.basePriceCost ?? null,
      product.printCost ?? null,
      product.totalCost ?? null,
      product.printType,
      product.fitDescription,
      JSON.stringify(product.images),
      JSON.stringify(product.variants),
      JSON.stringify(product),
      JSON.stringify(product.designIds || []),
      existingRow?.publication_status || product.publicationStatus || 'published',
      product.isComplete !== false,
      product.attentionReason || null,
      product.inStock !== false,
      Number(product.stockCount || 0),
      product.sourceUpdatedAt ? new Date(product.sourceUpdatedAt) : null,
    ]
  );
  return result.rows?.[0] || null;
}

export async function tryAcquirePrintroveCatalogLock(client) {
  const result = await client.query('SELECT pg_try_advisory_lock($1, $2) AS locked', [731024, 1]);
  return result.rows?.[0]?.locked === true;
}

export async function runCatalogPersistenceTransaction(client, persist) {
  await client.query('BEGIN');
  try {
    const result = await persist((text, params) => client.query(text, params));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export function calculateCatalogSyncStats(existingRows, products) {
  const existingById = new Map((existingRows || []).map((row) => [row.id, row]));
  const currentIds = new Set((products || []).map((product) => product.id));
  return {
    newProductsCount: (products || []).filter((product) => !existingById.has(product.id)).length,
    updatedProductsCount: (products || []).filter((product) => {
      const oldPayload = existingById.get(product.id)?.product_payload || {};
      return existingById.has(product.id) &&
        (!oldPayload.sourceHash || oldPayload.sourceHash !== product.sourceHash);
    }).length,
    unavailableProductsCount: (products || []).filter(
      (product) => product.inStock === false || Number(product.availableVariantCount) === 0
    ).length,
    archivedProductsCount: Array.from(existingById.values()).filter(
      (row) => row.is_active !== false && !currentIds.has(row.id)
    ).length,
  };
}

/**
 * Fetches all saved Product Library templates, per-variant inventory, categories & designs
 * from Printrove, persists them into Postgres (`printrove_products` & `printrove_designs`),
 * preserves Trevori-specific overrides, and optionally syncs to Shopify.
 */
export async function syncPrintroveCatalogToDb({
  reason = 'manual',
  tokenOverride,
  pushToShopify = false,
  fetchImpl = fetch,
} = {}) {
  if (catalogSyncPromise && !tokenOverride && !pushToShopify) {
    return catalogSyncPromise;
  }

  const execute = async () => {
    if (!tokenOverride && !isPrintroveConfigured()) {
      throw new PrintroveConfigError();
    }

    let syncClient = null;
    let advisoryLockAcquired = false;
    let existingRowsMap = new Map();

    try {
      if (isDatabaseConfigured()) {
        await ensureSchema();
        syncClient = await getPool().connect();
        advisoryLockAcquired = await tryAcquirePrintroveCatalogLock(syncClient);
        if (!advisoryLockAcquired) {
          throw new PrintroveSyncInProgressError();
        }
      }

      const settings = await getPrintroveSettings();
      if (isDatabaseConfigured()) {
        const existingRes = await query(`SELECT * FROM printrove_products`);
        existingRowsMap = new Map(existingRes.rows.map((r) => [r.id, r]));
      }

      const [rawProductSummaries, inventoryList] = await Promise.all([
        fetchAllPaginated((page) => `/external/products?page=${page}&per_page=20`, 'products', {
          tokenOverride,
          fetchImpl,
        }),
        fetchAllPaginated((page) => `/external/inventory?page=${page}&per_page=20`, 'products', {
          tokenOverride,
          fetchImpl,
        }),
      ]);

      validatePrintroveProductSummaries(rawProductSummaries);

      const inventoryMap = new Map(inventoryList.map((inv) => [Number(inv.id), inv]));
      const fingerprintByProductId = new Map(rawProductSummaries.map((summary) => {
        const productId = `printrove-${summary.id}`;
        const catalogId = Number(summary.product?.id || summary.product_id || 0);
        return [productId, fingerprintPrintroveSummary(summary, inventoryMap.get(catalogId))];
      }));

      const currentRows = Array.from(existingRowsMap.values()).filter((row) => row.is_active !== false);
      const upstreamSnapshotUnchanged = isDatabaseConfigured() &&
        fingerprintByProductId.size === currentRows.length &&
        Array.from(fingerprintByProductId.entries()).every(([id, fingerprint]) => {
          const row = existingRowsMap.get(id);
          let payload = row?.product_payload || {};
          if (typeof payload === 'string') {
            try { payload = JSON.parse(payload); } catch { payload = {}; }
          }
          return Boolean(fingerprint && payload.sourceFingerprint === fingerprint);
        });

      if (upstreamSnapshotUnchanged) {
        const allProducts = currentRows.map((row) => mergeTrevoriRowIntoProduct(row.product_payload || {}, row));
        const publishedProducts = allProducts
          .filter((product) => product.publicationStatus === 'published' && product.isComplete !== false)
          .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || (b.printroveProductId || 0) - (a.printroveProductId || 0));
        const syncCounts = calculateCatalogSyncStats(currentRows, allProducts);
        syncCounts.newProductsCount = 0;
        syncCounts.updatedProductsCount = 0;
        syncCounts.archivedProductsCount = 0;
        const stats = {
          totalImported: allProducts.length,
          publishedCount: publishedProducts.length,
          draftCount: allProducts.filter((product) => product.publicationStatus === 'draft').length,
          needsAttentionCount: allProducts.filter((product) => !product.isComplete || !product.inStock).length,
          ...syncCounts,
          designsCount: 0,
          unchanged: true,
        };
        const syncedAt = new Date().toISOString();
        await query(
          `UPDATE printrove_settings
           SET last_product_sync_at = now(), last_product_sync_status = 'success', last_product_sync_error = null
           WHERE id = 'default'`
        );
        await logSyncEvent('catalog', 'success', {
          reason,
          productsCount: allProducts.length,
          publishedCount: publishedProducts.length,
          ...syncCounts,
          unchanged: true,
          syncedAt,
        });
        invalidatePrintroveMemoryCache();
        cachedProducts = publishedProducts;
        lastFetchTime = Date.now();
        return { products: publishedProducts, allProducts, stats, syncedAt };
      }

      const [designsList, categoryByParentMap] = await Promise.all([
        fetchAllPaginated((page) => `/external/designs?page=${page}&per_page=20`, 'designs', {
          tokenOverride,
          fetchImpl,
        }).catch(() => []),
        resolveCategoryByParentMap({ tokenOverride, fetchImpl }),
      ]);

      const detailedProducts = await fetchCompletePrintroveProductDetails(rawProductSummaries, async (summary) => {
        const { data } = await printroveRequest(`/external/products/${summary.id}`, {
          tokenOverride,
          fetchImpl,
        });
        return data?.product;
      });

      // Fetch real per-variant inventory & catalog blank variant metadata (weight, GST, dimensions)
      const uniqueParentIds = Array.from(
        new Set(detailedProducts.map((p) => Number(p?.product?.id)).filter((id) => Number.isInteger(id) && id > 0))
      );
      const variantInventoryMap = new Map();
      const parentDetailMap = new Map();

      await runWithConcurrency(uniqueParentIds, 3, async (parentId) => {
        const invRes = await printroveRequest(`/external/inventory?product_id=${parentId}`, {
          tokenOverride,
          fetchImpl,
        }).catch(() => null);
        const invVariants = Array.isArray(invRes?.data?.product?.variants)
          ? invRes.data.product.variants
          : [];
        for (const iv of invVariants) {
          if (iv?.id) variantInventoryMap.set(`${parentId}:${iv.id}`, iv);
        }

        const catId = categoryByParentMap.get(parentId);
        if (catId) {
          const catRes = await printroveRequest(`/external/categories/${catId}/products/${parentId}`, {
            tokenOverride,
            fetchImpl,
          }).catch(() => null);
          const catVariants = Array.isArray(catRes?.data?.product?.variants)
            ? catRes.data.product.variants
            : [];
          for (const cv of catVariants) {
            if (cv?.id) parentDetailMap.set(`${parentId}:${cv.id}`, cv);
          }
        }
      });

      const allMappedProducts = detailedProducts
        .filter(Boolean)
        .map((fullProd) => {
          const id = `printrove-${fullProd.id}`;
          const product = mapPrintroveProduct(fullProd, {
            inventoryMap,
            variantInventoryMap,
            parentDetailMap,
            categoryByParentMap,
            settings,
            existingRow: existingRowsMap.get(id) || null,
          });
          product.sourceFingerprint = fingerprintByProductId.get(id) || undefined;
          return product;
        });

      const syncCounts = calculateCatalogSyncStats(Array.from(existingRowsMap.values()), allMappedProducts);

      let mergedAllProducts = allMappedProducts;

      if (isDatabaseConfigured()) {
        const activeIds = allMappedProducts.map((p) => p.id);
        const syncQuery = (text, params) => syncClient.query(text, params);
        await runCatalogPersistenceTransaction(syncClient, async (syncQuery) => {
          for (const product of allMappedProducts) {
            const existing = existingRowsMap.get(product.id) || null;
            const row = await upsertMappedProductToDb(product, existing, syncQuery);
            if (row) existingRowsMap.set(product.id, row);
          }

          if (activeIds.length > 0) {
            await syncQuery(
              `UPDATE printrove_products
               SET is_active = false,
                   publication_status = 'archived',
                   discontinued_at = COALESCE(discontinued_at, now()),
                   synced_at = now()
               WHERE is_active = true AND NOT (id = ANY($1::text[]))`,
              [activeIds]
            );
          } else {
            await syncQuery(
              `UPDATE printrove_products
               SET is_active = false,
                   publication_status = 'archived',
                   discontinued_at = COALESCE(discontinued_at, now()),
                   synced_at = now()
               WHERE is_active = true`
            );
          }

          await persistDesignsToDb(designsList, allMappedProducts, syncQuery);

          await syncQuery(
            `UPDATE printrove_settings
             SET last_product_sync_at = now(),
                 last_product_sync_status = 'success',
                 last_product_sync_error = null
             WHERE id = 'default'`
          );
        });

        mergedAllProducts = allMappedProducts.map((p) =>
          mergeTrevoriRowIntoProduct(p, existingRowsMap.get(p.id) || null)
        );
      }

      const publishedProducts = mergedAllProducts
        .filter((p) => p.publicationStatus === 'published' && p.isComplete !== false)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || (b.printroveProductId || 0) - (a.printroveProductId || 0));

      invalidatePrintroveMemoryCache();
      cachedProducts = publishedProducts;
      lastFetchTime = Date.now();

      let shopifySync = null;
      if (pushToShopify) {
        shopifySync = await syncPrintroveProductsToShopify({ fetchImpl }).catch((err) => ({
          status: 'failed',
          error: err?.message || 'Shopify sync failed',
        }));
      }

      const stats = {
        totalImported: mergedAllProducts.length,
        publishedCount: publishedProducts.length,
        draftCount: mergedAllProducts.filter((p) => p.publicationStatus === 'draft').length,
        needsAttentionCount: mergedAllProducts.filter((p) => !p.isComplete || !p.inStock).length,
        ...syncCounts,
        designsCount: designsList.length,
      };

      const summary = {
        reason,
        productsCount: mergedAllProducts.length,
        publishedCount: publishedProducts.length,
        ...syncCounts,
        designsCount: designsList.length,
        shopifySync,
        syncedAt: new Date().toISOString(),
      };
      await logSyncEvent('catalog', 'success', summary);

      return {
        products: publishedProducts,
        allProducts: mergedAllProducts,
        stats,
        shopifySync,
        syncedAt: summary.syncedAt,
      };
    } catch (err) {
      if (isDatabaseConfigured()) {
        await query(
          `UPDATE printrove_settings
           SET last_product_sync_at = now(),
               last_product_sync_status = 'failed',
               last_product_sync_error = $1
           WHERE id = 'default'`,
          [String(err?.message || 'Catalog sync failed').slice(0, 1000)]
        ).catch(() => {});
      }
      await logSyncEvent('catalog', 'failed', { reason }, err?.message || 'Catalog sync failed');
      throw err;
    } finally {
      if (syncClient) {
        if (advisoryLockAcquired) {
          await syncClient.query('SELECT pg_advisory_unlock($1, $2)', [731024, 1]).catch(() => {});
        }
        syncClient.release();
      }
    }
  };

  if (tokenOverride || pushToShopify) {
    return execute();
  }

  catalogSyncPromise = execute().finally(() => {
    catalogSyncPromise = null;
  });

  return catalogSyncPromise;
}

async function readCachedProductsFromDb({ readOnly = false } = {}) {
  if (!isDatabaseConfigured()) return null;
  try {
    if (!readOnly) await ensureSchema();
    const { rows } = await query(
      `SELECT *
       FROM printrove_products
       WHERE is_active = true
         AND publication_status = 'published'
         AND is_complete = true
       ORDER BY sort_order ASC, printrove_product_id DESC`
    );

    if (!rows.length) return { products: [], newestSyncMs: 0 };

    let newestSyncMs = 0;
    const products = rows.map((row) => {
      const syncMs = row.synced_at ? new Date(row.synced_at).getTime() : 0;
      if (syncMs > newestSyncMs) newestSyncMs = syncMs;
      return mergeTrevoriRowIntoProduct(row.product_payload || {}, row);
    });

    return { products, newestSyncMs };
  } catch (err) {
    if (readOnly) throw new PrintroveApiError('Product storage is unavailable.', 503, 'CATALOG_UNAVAILABLE');
    console.warn('[Printrove] Failed reading cached products from DB:', err?.message || err);
    return null;
  }
}

/**
 * Primary catalog reader for storefront, AI stylist, and server pricing.
 * Returns fresh cached DB products fast; automatically syncs when empty or stale.
 */
export async function fetchPrintroveStoreProducts(token, forceRefresh = false) {
  const now = Date.now();
  if (!token && !forceRefresh && cachedProducts && now - lastFetchTime < MEMORY_CACHE_TTL_MS) {
    return cachedProducts;
  }

  if (!token && !isPrintroveConfigured()) {
    const dbOnly = await readCachedProductsFromDb();
    return dbOnly?.products || [];
  }

  if (!token && !forceRefresh) {
    const dbCache = await readCachedProductsFromDb();
    const settings = dbCache ? await getPrintroveSettings() : null;
    const dynamicStaleMs = settings?.pollIntervalSeconds
      ? settings.pollIntervalSeconds * 1000
      : DB_STALE_TTL_MS;
    if (dbCache && dbCache.products.length > 0 && now - dbCache.newestSyncMs < dynamicStaleMs) {
      cachedProducts = dbCache.products;
      lastFetchTime = now;
      return dbCache.products;
    }
  }

  try {
    const { products } = await syncPrintroveCatalogToDb({
      reason: forceRefresh ? 'force_refresh' : 'auto_refresh',
      tokenOverride: token,
    });
    return products;
  } catch (err) {
    console.warn('[Printrove] Live sync failed, falling back to cache:', err?.message || err);
    if (cachedProducts) return cachedProducts;
    const dbCache = await readCachedProductsFromDb();
    return dbCache?.products || [];
  }
}

/* ------------------------------------------------------------------ */
/* Shopify <-> Printrove Synchronization Bridge                        */
/* ------------------------------------------------------------------ */

export async function getPrintroveStores({ fetchImpl = fetch } = {}) {
  if (!isPrintroveConfigured()) return [];
  const { data } = await printroveRequest('/external/stores', { fetchImpl });
  return Array.isArray(data?.stores) ? data.stores : [];
}

/**
 * Synchronizes Printrove products to the connected Shopify store.
 * Strategy:
 * 1. If Printrove Store Connect has a Shopify store with `can_push: true`,
 *    use Printrove's native `POST /external/products/{id}/push` + poll push job.
 * 2. Otherwise, if `SHOPIFY_ADMIN_TOKEN` is configured, sync directly via
 *    Shopify Admin GraphQL (`productSet`).
 * 3. Otherwise report an actionable status without failing Printrove catalog sync.
 */
export async function syncPrintroveProductsToShopify({ fetchImpl = fetch } = {}) {
  const products = await fetchPrintroveStoreProducts(undefined, false);
  if (!products.length) {
    return { status: 'skipped', mode: 'none', reason: 'No Printrove products to push.', pushed: [] };
  }

  const stores = await getPrintroveStores({ fetchImpl }).catch(() => []);
  const shopifyStore = stores.find(
    (s) => String(s.platform || '').toLowerCase() === 'shopify' && s.can_push === true
  );

  // Path 1: Native Printrove -> Shopify Store Connect Push
  if (shopifyStore) {
    const results = [];
    for (const product of products) {
      if (product.shopifyProductId) {
        results.push({ id: product.id, status: 'already_linked', shopifyProductId: product.shopifyProductId });
        continue;
      }

      const variantPrices = (product.variants || []).map((v) => ({
        variant_id: Number(v.templateVariantId || v.id),
        selling_price: Math.max(Number(v.priceINR || product.priceINR || 999), Math.ceil((product.totalCost || 0) + 1)),
      }));

      try {
        const { data } = await printroveRequest(`/external/products/${product.printroveProductId}/push`, {
          method: 'POST',
          fetchImpl,
          body: {
            store_id: shopifyStore.id,
            publish: true,
            title: product.name,
            description: product.descriptionHtml || product.fitDescription,
            tags: Array.from(new Set([product.category, product.gender, 'Printrove', 'Trevori', product.id].filter(Boolean))),
            variant_prices: variantPrices,
            push_front_mockup: true,
            push_back_mockup: true,
          },
        });

        let job = data?.push_job;
        if (job?.id && (job.status === 'pending' || job.status === 'processing')) {
          for (let i = 0; i < 3; i += 1) {
            await sleep(1200);
            const polled = await printroveRequest(`/external/push-jobs/${job.id}`, { fetchImpl }).catch(() => null);
            if (polled?.data?.push_job) {
              job = polled.data.push_job;
              if (job.status === 'completed' || job.status === 'failed') break;
            }
          }
        }

        if (isDatabaseConfigured() && job) {
          await query(
            `UPDATE printrove_products
             SET shopify_push_job_id = $2,
                 shopify_push_status = $3,
                 shopify_product_id = COALESCE($4, shopify_product_id),
                 shopify_product_url = COALESCE($5, shopify_product_url),
                 shopify_sync_error = $6
             WHERE id = $1`,
            [
              product.id,
              job.id || null,
              job.status || 'pending',
              job.store_product_id || null,
              job.store_product_url || null,
              job.error_message || null,
            ]
          );
        }

        results.push({
          id: product.id,
          jobId: job?.id,
          status: job?.status || 'queued',
          shopifyProductId: job?.store_product_id || null,
          shopifyProductUrl: job?.store_product_url || null,
        });
      } catch (err) {
        if (isDatabaseConfigured()) {
          await query(
            `UPDATE printrove_products SET shopify_push_status = 'failed', shopify_sync_error = $2 WHERE id = $1`,
            [product.id, err?.message || 'Push failed']
          ).catch(() => {});
        }
        results.push({ id: product.id, status: 'failed', error: err?.message || 'Push failed' });
      }
    }

    const summary = { status: 'completed', mode: 'printrove_store_connect', store: shopifyStore, results };
    await logSyncEvent('shopify_push', 'success', summary);
    return summary;
  }

  // Path 2: Direct Shopify Admin GraphQL Sync
  if (isShopifyAdminConfigured()) {
    const results = [];
    for (const product of products) {
      try {
        const res = await syncPrintroveProductToShopifyAdmin(product);
        if (isDatabaseConfigured() && res.synced) {
          await query(
            `UPDATE printrove_products
             SET shopify_push_status = 'completed',
                 shopify_product_id = COALESCE($2, shopify_product_id),
                 shopify_product_url = COALESCE($3, shopify_product_url),
                 shopify_variant_map = COALESCE($4::jsonb, shopify_variant_map),
                 shopify_sync_error = null
             WHERE id = $1`,
            [
              product.id,
              res.shopifyProductId || null,
              res.shopifyProductUrl || null,
              res.variantMap ? JSON.stringify(res.variantMap) : null,
            ]
          );
        }
        results.push({ id: product.id, status: res.synced ? 'completed' : 'skipped', ...res });
      } catch (err) {
        if (isDatabaseConfigured()) {
          await query(
            `UPDATE printrove_products SET shopify_push_status = 'failed', shopify_sync_error = $2 WHERE id = $1`,
            [product.id, err?.message || 'Shopify Admin sync failed']
          ).catch(() => {});
        }
        results.push({ id: product.id, status: 'failed', error: err?.message || 'Shopify Admin sync failed' });
      }
    }

    const allFailed = results.length > 0 && results.every((r) => r.status === 'failed');
    const summary = {
      status: allFailed ? 'failed' : 'completed',
      mode: 'shopify_admin_api',
      results,
    };
    await logSyncEvent('shopify_push', summary.status, summary);
    return summary;
  }

  // Path 3: Neither connection is active yet
  const reason =
    stores.length > 0
      ? `Printrove has ${stores.length} store entry (${stores.map((s) => `${s.platform}:${s.connection_status}`).join(', ')}) with can_push=false, and SHOPIFY_ADMIN_TOKEN is not configured.`
      : 'No push-capable Shopify store is connected in Printrove Store Connect and SHOPIFY_ADMIN_TOKEN is not configured.';

  return {
    status: 'action_required',
    mode: 'none',
    reason,
    stores,
  };
}

/* ------------------------------------------------------------------ */
/* Account Overview, Pincode & Serviceability                          */
/* ------------------------------------------------------------------ */

export async function getPrintroveAccountOverview({ fetchImpl = fetch } = {}) {
  if (!isPrintroveConfigured()) {
    return {
      configured: false,
      connected: false,
      error: 'Printrove API credentials are not configured.',
    };
  }

  const tokenState = await loadTokenState();
  const claims = decodeJwtClaims(tokenState?.accessToken);

  const [health, profile, credits, stores, pushJobs] = await Promise.all([
    printroveRequest('/external/health', { requireAuth: false, fetchImpl }).catch((e) => ({ error: e.message })),
    printroveRequest('/external/profile', { fetchImpl }).catch((e) => ({ error: e.message })),
    printroveRequest('/external/credits', { fetchImpl }).catch((e) => ({ error: e.message })),
    printroveRequest('/external/stores', { fetchImpl }).catch((e) => ({ error: e.message })),
    printroveRequest('/external/push-jobs?page=1&per_page=10', { fetchImpl }).catch(() => null),
  ]);

  let recentLogs = [];
  let lastProductSync = null;
  let lastSuccessfulProductSyncAt = null;
  let fulfillmentCounts = {};
  let productCounts = {
    totalImported: 0,
    published: 0,
    draft: 0,
    archived: 0,
    needsAttention: 0,
    discontinued: 0,
    inStock: 0,
  };
  let settings = await getPrintroveSettings();

  if (isDatabaseConfigured()) {
    try {
      await ensureSchema();
      const [logsRes, countsRes, prodStatsRes] = await Promise.all([
        query(`SELECT id, sync_type, status, summary, error_message, created_at FROM printrove_sync_logs ORDER BY created_at DESC LIMIT 20`),
        query(`SELECT printrove_submission_status, count(*)::int AS count FROM orders GROUP BY printrove_submission_status`),
        query(`
          SELECT
            count(*) FILTER (WHERE is_active = true)::int AS total_active,
            count(*) FILTER (WHERE is_active = true AND publication_status = 'published')::int AS published,
            count(*) FILTER (WHERE is_active = true AND publication_status = 'draft')::int AS draft,
            count(*) FILTER (WHERE publication_status = 'archived' OR is_active = false)::int AS archived,
            count(*) FILTER (WHERE is_active = true AND (NOT is_complete OR NOT in_stock OR attention_reason IS NOT NULL))::int AS needs_attention,
            count(*) FILTER (WHERE discontinued_at IS NOT NULL)::int AS discontinued,
            count(*) FILTER (WHERE is_active = true AND in_stock = true)::int AS in_stock
          FROM printrove_products
        `),
      ]);
      recentLogs = logsRes.rows;
      const catalogLogs = recentLogs.filter((log) => log.sync_type === 'catalog');
      const latestCatalogLog = catalogLogs[0];
      lastSuccessfulProductSyncAt = catalogLogs.find((log) => log.status === 'success')?.created_at || null;
      if (latestCatalogLog) {
        lastProductSync = {
          status: latestCatalogLog.status,
          syncedAt: latestCatalogLog.created_at,
          error: latestCatalogLog.error_message || null,
          summary: latestCatalogLog.summary || {},
        };
      }
      fulfillmentCounts = Object.fromEntries(
        countsRes.rows.map((r) => [r.printrove_submission_status || 'none', r.count])
      );
      const sRow = prodStatsRes.rows[0];
      if (sRow) {
        productCounts = {
          totalImported: Number(sRow.total_active || 0),
          published: Number(sRow.published || 0),
          draft: Number(sRow.draft || 0),
          archived: Number(sRow.archived || 0),
          needsAttention: Number(sRow.needs_attention || 0),
          discontinued: Number(sRow.discontinued || 0),
          inStock: Number(sRow.in_stock || 0),
        };
      }
    } catch {
      /* ignore DB read error in overview */
    }
  }

  const profileData = profile?.data?.profile || null;
  const addr = profileData?.address || {};
  const billingMissing = [];
  if (!addr.country) billingMissing.push('country');
  if (!addr.state) billingMissing.push('state');
  if (!addr.pincode) billingMissing.push('pincode');
  const billingReady = Boolean(profileData) && billingMissing.length === 0;

  return {
    configured: true,
    connected: Boolean(profileData || credits?.data?.credits),
    merchantId: tokenState?.merchantId || (claims?.merchantId ? String(claims.merchantId) : null),
    tokenExpiresAt: claims?.exp ? new Date(claims.exp * 1000).toISOString() : null,
    hasRefreshToken: Boolean(tokenState?.refreshToken),
    webhookConfigured: Boolean(String(process.env.PRINTROVE_WEBHOOK_SECRET || '').trim()),
    shopifyAdminConfigured: isShopifyAdminConfigured(),
    billingReady,
    billingMissing,
    health: health?.data || { error: health?.error },
    profile: profileData,
    credits: credits?.data?.credits || null,
    stores: stores?.data?.stores || [],
    pushJobs: pushJobs?.data?.push_jobs || [],
    settings,
    productCounts,
    lastProductSync,
    lastSuccessfulProductSyncAt,
    fulfillmentCounts,
    recentLogs,
  };
}

export async function lookupPrintrovePincode(pincode, { fetchImpl = fetch } = {}) {
  const clean = String(pincode || '').replace(/\D/g, '').slice(0, 6);
  if (!/^\d{6}$/.test(clean)) {
    throw new PrintroveApiError('Please enter a valid 6-digit Indian PIN code.', 400, 'INVALID_PINCODE');
  }

  const { data } = await printroveRequest(`/external/pincode/${clean}`, { fetchImpl });
  return {
    pincode: data.pincode || clean,
    city: data.city || '',
    state: data.state || '',
    country: data.country || 'India',
  };
}

export async function checkPrintroveServiceability(
  { country = 'India', pincode, weightGrams = 350, cod = false },
  { fetchImpl = fetch } = {}
) {
  const cleanPin = String(pincode || '').replace(/\D/g, '').slice(0, 10);
  if (!cleanPin) {
    throw new PrintroveApiError('Pincode is required for serviceability check.', 400, 'REQUIRED_FIELD_MISSING');
  }
  const weight = Math.max(50, Math.round(Number(weightGrams) || 350));
  const qs = new URLSearchParams({
    country: String(country || 'India'),
    pincode: cleanPin,
    weight: String(weight),
    cod: cod ? 'true' : 'false',
  });
  const { data } = await printroveRequest(`/external/serviceability?${qs.toString()}`, { fetchImpl });
  return Array.isArray(data?.couriers) ? data.couriers : [];
}

/* ------------------------------------------------------------------ */
/* Server-Side Checkout Line Item Resolution                           */
/* ------------------------------------------------------------------ */

export async function resolvePrintroveLineItem(item, { readOnly = false } = {}) {
  const productId = String(item?.productId || '').trim();
  const explicitShopifyVariantId = String(item?.shopifyVariantId || '').trim();
  const explicitSku = String(item?.sku || '').trim();
  if (!productId.startsWith('printrove-') && !explicitShopifyVariantId && !explicitSku) {
    return null;
  }

  const products = readOnly ? (await readCachedProductsFromDb({ readOnly: true }))?.products || [] : await fetchPrintroveStoreProducts(undefined, false);
  const matchedProduct =
    products.find((p) => p.id === productId) ||
    products.find((p) => explicitShopifyVariantId && Object.values(p.shopifyVariantMap || {}).includes(explicitShopifyVariantId)) ||
    products.find((p) => explicitSku && (p.variants || []).some((v) => v.sku === explicitSku));
  if (!matchedProduct) return null;

  const desiredColor = String(item?.color || '').trim().toLowerCase();
  const desiredSize = String(item?.size || '').trim().toLowerCase();
  const explicitVariantId = String(
    item?.templateVariantId || item?.selectedVariantId || item?.variantId || ''
  ).trim();

  const variants = Array.isArray(matchedProduct.variants) ? matchedProduct.variants : [];
  let matchedVariant =
    variants.find((v) => explicitVariantId && (String(v.id) === explicitVariantId || String(v.templateVariantId) === explicitVariantId)) ||
    variants.find((v) => explicitSku && v.sku === explicitSku) ||
    variants.find(
      (v) =>
        v.color.toLowerCase() === desiredColor &&
        v.size.toLowerCase() === desiredSize
    );

  if (!matchedVariant && explicitShopifyVariantId && matchedProduct.shopifyVariantMap) {
    const entry = Object.entries(matchedProduct.shopifyVariantMap).find(
      ([, shopVarId]) => String(shopVarId) === explicitShopifyVariantId
    );
    if (entry) {
      const [key] = entry;
      matchedVariant = variants.find((v) => String(v.templateVariantId) === key || String(v.id) === key || v.sku === key);
    }
  }

  if (!matchedVariant) {
    return null;
  }

  return {
    source: 'printrove',
    productId: matchedProduct.id,
    printroveProductId: matchedProduct.printroveProductId,
    templateVariantId: Number(matchedVariant.templateVariantId || matchedVariant.id),
    sku: matchedVariant.sku || undefined,
    name: matchedProduct.name,
    size: matchedVariant.size || item.size || 'L',
    color: matchedVariant.color || item.color || 'Classic',
    quantity: Number(item.quantity || 1),
    unitPriceINR: Number(matchedVariant.priceINR || matchedProduct.priceINR),
    image: matchedVariant.mockupFront || matchedProduct.images?.primary || undefined,
    available: matchedVariant.available !== false && matchedProduct.inStock !== false,
  };
}

/* ------------------------------------------------------------------ */
/* Order Submission, Duplicate Prevention & Error Handling             */
/* ------------------------------------------------------------------ */

function splitAddressLines(fullAddress, address2Input = '') {
  const raw = String(fullAddress || '').trim().replace(/\s+/g, ' ');
  const line2Raw = String(address2Input || '').trim().replace(/\s+/g, ' ');

  if (raw.length <= 55) {
    return {
      address1: raw,
      address2: line2Raw.slice(0, 55),
      address3: '',
    };
  }

  // Split nicely on word/comma boundaries within Printrove's 55-char line limits.
  const chunks = [];
  let remaining = line2Raw ? `${raw}, ${line2Raw}` : raw;
  while (remaining.length > 0 && chunks.length < 3) {
    if (remaining.length <= 55) {
      chunks.push(remaining);
      remaining = '';
      break;
    }
    let cut = remaining.lastIndexOf(',', 55);
    if (cut < 20) cut = remaining.lastIndexOf(' ', 55);
    if (cut < 15) cut = 55;
    chunks.push(remaining.slice(0, cut).replace(/[,\s]+$/, ''));
    remaining = remaining.slice(cut).replace(/^[,\s]+/, '');
  }

  return {
    address1: (chunks[0] || raw.slice(0, 55)).padEnd(3, '.'),
    address2: chunks[1] || '',
    address3: chunks[2] || '',
  };
}

export function normalizeCustomerForPrintrove(orderRow) {
  const details =
    orderRow.shipping_details && typeof orderRow.shipping_details === 'object'
      ? orderRow.shipping_details
      : {};

  const rawName = String(details.name || orderRow.customer_name || 'Trevori Customer')
    .trim()
    .replace(/\s+/g, ' ');
  const name = (rawName.length < 3 ? `${rawName} Customer` : rawName).slice(0, 55);

  const phoneDigits = String(details.phone || orderRow.customer_phone || '').replace(/\D/g, '');
  const number = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : phoneDigits;

  const email = String(details.email || orderRow.customer_email || '').trim();
  const pincode = String(details.pincode || '').replace(/\D/g, '').slice(0, 6);
  const city = String(details.city || '').trim().slice(0, 80);
  const state = String(details.state || '').trim().slice(0, 80);
  const country = String(details.country || 'India').trim().slice(0, 60);

  const addressSource = details.address1 || orderRow.shipping_address || '';
  const { address1, address2, address3 } = splitAddressLines(addressSource, details.address2 || '');

  if (name.length < 3) throw new PrintroveApiError('Customer name is required (min 3 characters).', 422, 'VALIDATION_ERROR');
  if (number.length < 10) throw new PrintroveApiError('Valid 10-digit customer phone number is required for Printrove dispatch.', 422, 'VALIDATION_ERROR');
  if (address1.length < 3) throw new PrintroveApiError('Shipping street address is required for Printrove dispatch.', 422, 'VALIDATION_ERROR');
  if (!/^\d{6}$/.test(pincode) && country.toLowerCase() === 'india') {
    throw new PrintroveApiError('Valid 6-digit Indian PIN code is required for Printrove dispatch.', 422, 'VALIDATION_ERROR');
  }
  if (!city || !state) {
    throw new PrintroveApiError('City and state are required for Printrove dispatch.', 422, 'VALIDATION_ERROR');
  }

  return {
    name,
    ...(email ? { email } : {}),
    number,
    address1,
    ...(address2 ? { address2 } : {}),
    ...(address3 ? { address3 } : {}),
    pincode,
    city,
    state,
    country,
  };
}

export function mapPrintroveStatusToTrevori(printroveStatus, trackingEvents = []) {
  const latestMilestone = Array.isArray(trackingEvents) && trackingEvents.length
    ? String(trackingEvents[trackingEvents.length - 1]?.milestone || '').toLowerCase()
    : '';
  const status = String(printroveStatus || '').toLowerCase().trim();

  if (status === 'cancelled') return 'cancelled';
  if (status === 'delivered' || latestMilestone === 'delivered') return 'delivered';
  if (latestMilestone === 'out-for-delivery') return 'out_for_delivery';
  if (latestMilestone === 'in-transit') return 'in_transit';
  if (status === 'shipped' || status === 'dispatched') return 'dispatched';
  if (status === 'qc_passed' || status === 'preview_passed' || status === 'kitted' || status === 'packed') {
    return 'quality_check';
  }
  if (
    status === 'received' ||
    status === 'unconfirmed' ||
    status === 'batched' ||
    status === 'picked' ||
    status === 'printing' ||
    status === 'printed' ||
    status === 'additional-info-required'
  ) {
    return 'processing';
  }
  return null;
}

export function hasAuthoritativeCapturedPayment(orderRow) {
  if (!orderRow || orderRow.shopify_imported === true || orderRow.status !== 'paid' || orderRow.payment_status !== 'captured' ||
      orderRow.lifecycle_state !== 'PAYMENT_VERIFIED' || orderRow.refund_status !== 'none') return false;
  const totalINR = Number(orderRow.total_inr);
  const totalPaise = Number(orderRow.total_paise);
  const paidAt = orderRow.paid_at && new Date(orderRow.paid_at).getTime();
  if (!paidAt || !Number.isFinite(paidAt) || paidAt > Date.now() ||
      !Number.isSafeInteger(totalINR) || totalINR <= 0 ||
      !Number.isSafeInteger(totalPaise) || totalPaise <= 0 ||
      !Number.isSafeInteger(totalINR * 100) || totalPaise !== totalINR * 100 ||
      orderRow.currency !== 'INR' || orderRow.refunded_paise == null ||
      Number(orderRow.refunded_paise) !== 0) return false;
  // The capture transaction binds these IDs to the verified provider amount.
  return Boolean(String(orderRow.razorpay_order_id || '').trim()) &&
    Boolean(String(orderRow.razorpay_payment_id || '').trim());
}

// Explicit line ownership overrides legacy variant and product hints.
function isPrintroveOwnedLine(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.source) return item.source === 'printrove';
  return String(item.productId || '').startsWith('printrove-') || Boolean(item.templateVariantId);
}

async function applyPrintroveOrderPayloadToDb(
  trevoriOrderId,
  pOrder,
  submissionStatus = 'submitted',
  queryImpl = query
) {
  const trevoriMappedStatus = mapPrintroveStatusToTrevori(pOrder.status, pOrder.tracking_events);
  const trackingNumber = pOrder.tracking_number ? String(pOrder.tracking_number) : null;
  const trackingUrl = pOrder.tracking_url ? String(pOrder.tracking_url) : null;
  const courierName = pOrder.courier?.name ? String(pOrder.courier.name) : null;
  const trackingEvents = Array.isArray(pOrder.tracking_events) ? pOrder.tracking_events : [];
  const timeline = Array.isArray(pOrder.timeline) ? pOrder.timeline : [];

  const { rows } = await queryImpl(
    `UPDATE orders
     SET printrove_order_id = COALESCE($2, printrove_order_id),
         printrove_order_number = COALESCE($3, printrove_order_number),
         printrove_reference_number = COALESCE($4, printrove_reference_number),
         printrove_status = COALESCE($5, printrove_status),
         printrove_submission_status = $6,
         tracking_number = COALESCE(NULLIF($7, ''), tracking_number),
         printrove_tracking_url = COALESCE(NULLIF($8, ''), printrove_tracking_url),
         printrove_courier = COALESCE(NULLIF($9, ''), printrove_courier),
         printrove_tracking_events = CASE WHEN jsonb_array_length($10::jsonb) > 0 THEN $10::jsonb ELSE printrove_tracking_events END,
         printrove_timeline = CASE WHEN jsonb_array_length($11::jsonb) > 0 THEN $11::jsonb ELSE printrove_timeline END,
         status = CASE
           WHEN status IN ('cancelled', 'failed', 'refunded', 'refund_pending', 'partially_refunded') THEN status
           WHEN $12::text IS NOT NULL AND $12::text <> '' THEN $12::text
           ELSE status
         END,
         printrove_error_code = null,
         printrove_last_error = null,
         printrove_next_retry_at = null,
         printrove_submitted_at = COALESCE(printrove_submitted_at, now()),
         printrove_synced_at = now(),
         updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [
      trevoriOrderId,
      pOrder.id ? Number(pOrder.id) : null,
      pOrder.orderNumber || pOrder.order_number || null,
      pOrder.reference_number || trevoriOrderId,
      pOrder.status || 'received',
      submissionStatus,
      trackingNumber,
      trackingUrl,
      courierName,
      JSON.stringify(trackingEvents),
      JSON.stringify(timeline),
      trevoriMappedStatus,
    ]
  );

  return rows[0] || null;
}

/**
 * Safely and idempotently submits a paid Trevori order to Printrove.
 * - Guards against unpaid/cancelled orders
 * - Acquires an atomic DB claim so concurrent verify + webhook calls never duplicate
 * - Passes Idempotency-Key and unique reference_number
 * - Handles 409 DUPLICATE_REFERENCE via /external/orders/lookup reconciliation
 * - Handles 402 INSUFFICIENT_CREDITS / 422 / 5xx safely without losing the customer order
 */
export async function submitOrderToPrintrove(
  orderId,
  {
    forceRetry = false,
    fetchImpl = fetch,
    queryImpl = query,
    isDatabaseConfiguredImpl = isDatabaseConfigured,
    applyOrderPayloadImpl = applyPrintroveOrderPayloadToDb,
    logSyncEventImpl = logSyncEvent,
  } = {}
) {
  if (process.env.VERCEL_ENV === 'preview') {
    return { submitted: false, skipped: true, reason: 'Supplier dispatch is disabled in Preview.' };
  }
  if (!isDatabaseConfiguredImpl()) {
    return { submitted: false, skipped: true, reason: 'Database is not configured.' };
  }

  const existingRes = await queryImpl('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = existingRes.rows[0];
  if (!order) {
    throw new PrintroveApiError('Order not found.', 404, 'ORDER_NOT_FOUND');
  }

  if (order.printrove_order_id) {
    return {
      submitted: true,
      alreadySubmitted: true,
      printroveOrderId: order.printrove_order_id,
      printroveOrderNumber: order.printrove_order_number,
      printroveStatus: order.printrove_status,
      order,
    };
  }

  if (!hasAuthoritativeCapturedPayment(order)) {
    return {
      submitted: false,
      skipped: true,
      reason: 'Order lacks authoritative captured-payment confirmation.',
      order,
    };
  }

  const items = Array.isArray(order.items) ? order.items : [];
  const allowedStatuses = forceRetry ? ['none', 'pending', 'failed'] : ['none', 'pending'];
  if (!allowedStatuses.includes(order.printrove_submission_status)) {
    return { submitted: false, skipped: true, reason: 'Existing submission or review hold.' };
  }
  if (!items.some(isPrintroveOwnedLine)) {
    await queryImpl(
      `UPDATE orders SET printrove_submission_status = 'skipped', updated_at = now() WHERE id = $1 AND printrove_submission_status IN ('none', 'pending')`,
      [orderId]
    );
    return {
      submitted: false,
      skipped: true,
      reason: 'Order contains no Printrove fulfillment items.',
      order,
    };
  }

  if (!isPrintroveConfigured()) {
    await queryImpl(
      `UPDATE orders
       SET printrove_submission_status = 'failed',
           printrove_error_code = 'PRINTROVE_NOT_CONFIGURED',
           printrove_last_error = 'Printrove API credentials are not configured on the server.',
           updated_at = now()
       WHERE id = $1 AND printrove_order_id IS NULL
         AND printrove_submission_status IN ('none', 'pending', 'failed')`,
      [orderId]
    );
    return {
      submitted: false,
      errorCode: 'PRINTROVE_NOT_CONFIGURED',
      error: 'Printrove API credentials are not configured.',
    };
  }

  // Only the claim winner may submit. This serializes local contenders,
  // but cannot make an external request atomic with a later refund.
  const claimRes = await queryImpl(
    `UPDATE orders
     SET printrove_submission_status = 'submitting',
         printrove_idempotency_key = COALESCE(printrove_idempotency_key, $2),
         printrove_reference_number = COALESCE(printrove_reference_number, id),
         updated_at = now()
     WHERE id = $1
       AND printrove_order_id IS NULL
       AND status = 'paid' AND payment_status = 'captured'
       AND lifecycle_state = 'PAYMENT_VERIFIED'
       AND refund_status = 'none' AND refunded_paise = 0
       AND total_paise = total_inr::bigint * 100 AND currency = 'INR'
       AND razorpay_order_id = $4 AND razorpay_payment_id = $5
       AND items = $6::jsonb
       AND paid_at IS NOT NULL AND paid_at <= now() AND isfinite(paid_at)
       AND total_inr > 0
       AND UPPER(BTRIM(currency)) = 'INR'
       AND NULLIF(BTRIM(razorpay_order_id), '') IS NOT NULL
       AND NULLIF(BTRIM(razorpay_payment_id), '') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM webhook_events e WHERE e.provider = 'razorpay'
           AND e.event_type LIKE 'refund.%'
           AND e.payload #>> '{payload,refund,entity,payment_id}' = orders.razorpay_payment_id
       )
       AND printrove_submission_status = ANY($3::text[])
     RETURNING *`,
    [orderId, `trevori-${orderId}`, allowedStatuses, order.razorpay_order_id,
      order.razorpay_payment_id, JSON.stringify(items)]
  );

  const claimed = claimRes.rows[0];
  if (!claimed) {
    const latest = (await queryImpl('SELECT * FROM orders WHERE id = $1', [orderId])).rows[0];
    return {
      submitted: Boolean(latest?.printrove_order_id),
      alreadyInProgress: latest?.printrove_submission_status === 'submitting',
      printroveOrderId: latest?.printrove_order_id || null,
      order: latest,
    };
  }

  try {
    const customer = normalizeCustomerForPrintrove(claimed);
    const orderProducts = [];
    let printroveRetailTotal = 0;

    for (const item of claimed.items) {
      if (!isPrintroveOwnedLine(item)) continue;

      let templateVariantId = Number(item.templateVariantId);
      let sku = item.sku ? String(item.sku) : undefined;

      if (!Number.isInteger(templateVariantId) || templateVariantId <= 0) {
        const resolved = await resolvePrintroveLineItem(item, { readOnly: true });
        if (resolved) {
          templateVariantId = resolved.templateVariantId;
          sku = sku || resolved.sku;
        }
      }

      if (!Number.isInteger(templateVariantId) || templateVariantId <= 0) {
        if (!sku) {
          throw new PrintroveApiError(
            `Could not map product "${item.name}" (${item.color} / ${item.size}) to a Printrove library variant.`,
            422,
            'VARIANT_NOT_FOUND'
          );
        }
        orderProducts.push({ sku, quantity: Number(item.quantity || 1) });
      } else {
        orderProducts.push({ template_variant_id: templateVariantId, quantity: Number(item.quantity || 1) });
      }

      printroveRetailTotal += Number(item.unitPriceINR || 0) * Number(item.quantity || 1);
    }

    if (orderProducts.length === 0) {
      await queryImpl(
        `UPDATE orders SET printrove_submission_status = 'skipped', updated_at = now() WHERE id = $1`,
        [orderId]
      );
      return { submitted: false, skipped: true, reason: 'No Printrove line items mapped.' };
    }

    const payload = {
      reference_number: claimed.printrove_reference_number || claimed.id,
      retail_price: Math.max(1, Math.round(printroveRetailTotal || claimed.total_inr || 999)),
      cod: false,
      shipping_mode: 'printrove',
      customer,
      order_products: orderProducts,
    };

    const { data } = await printroveRequest('/external/orders', {
      method: 'POST',
      body: payload,
      idempotencyKey: claimed.printrove_idempotency_key || `trevori-${claimed.id}`,
      maxRetries: 0,
      fetchImpl,
    });

    const pOrder = data?.order;
    if (!pOrder?.id) {
      return { submitted: false, reconciliationRequired: true, errorCode: 'SUBMISSION_OUTCOME_UNKNOWN' };
    }
    const updatedOrder = await applyOrderPayloadImpl(claimed.id, pOrder, 'submitted', queryImpl);

    // Mirror order to Shopify Admin API if configured (non-blocking)
    if (isShopifyAdminConfigured() && !updatedOrder?.shopify_order_id) {
      syncOrderToShopifyAdmin(mapOrderRowInternal(updatedOrder || claimed))
        .then(async (sRes) => {
          if (sRes?.synced) {
            await queryImpl(
              `UPDATE orders SET shopify_order_id = $2, shopify_order_name = $3, shopify_sync_status = 'synced', shopify_last_error = null WHERE id = $1`,
              [claimed.id, sRes.shopifyOrderId, sRes.shopifyOrderName]
            );
          }
        })
        .catch(async (err) => {
          await queryImpl(
            `UPDATE orders SET shopify_sync_status = 'failed', shopify_last_error = $2 WHERE id = $1`,
            [claimed.id, err?.message || 'Shopify order mirror failed']
          ).catch(() => {});
        });
    }

    await logSyncEventImpl('order_submit', 'success', {
      orderId: claimed.id,
      printroveOrderId: pOrder.id,
      printroveOrderNumber: pOrder.orderNumber,
      creditsDeducted: pOrder.creditsDeducted,
    });

    return {
      submitted: true,
      printroveOrderId: pOrder.id || null,
      printroveOrderNumber: pOrder.orderNumber || null,
      printroveStatus: pOrder.status || 'received',
      merchantCreditsRemaining: data?.merchantCreditsRemaining || null,
      order: updatedOrder,
    };
  } catch (err) {
    // An uncertain response may have created the order. Hold the claim until
    // its reference is reconciled with Printrove.
    if (!(err instanceof PrintroveApiError) || err.retryable || err.status >= 500 ||
        err.status === 408 || (err.status === 409 && err.errorCode !== 'DUPLICATE_REFERENCE')) {
      return { submitted: false, reconciliationRequired: true, errorCode: 'SUBMISSION_OUTCOME_UNKNOWN' };
    }
    // Reconcile if Printrove reports the reference_number already exists!
    if (err instanceof PrintroveApiError && err.errorCode === 'DUPLICATE_REFERENCE') {
      try {
        const lookup = await printroveRequest(
          `/external/orders/lookup?reference=${encodeURIComponent(claimed.printrove_reference_number || claimed.id)}`,
          { fetchImpl }
        );
        if (lookup?.data?.order?.id) {
          const reconciled = await applyOrderPayloadImpl(claimed.id, lookup.data.order, 'submitted', queryImpl);
          return {
            submitted: true,
            reconciled: true,
            printroveOrderId: lookup.data.order.id,
            printroveOrderNumber: lookup.data.order.order_number,
            printroveStatus: lookup.data.order.status,
            order: reconciled,
          };
        }
      } catch (lookupErr) {
        console.warn('[Printrove] Failed reconciling DUPLICATE_REFERENCE:', lookupErr?.message || lookupErr);
      }
      return { submitted: false, reconciliationRequired: true, errorCode: 'SUBMISSION_OUTCOME_UNKNOWN' };
    }

    const errorCode = err?.errorCode || err?.code || 'ORDER_SUBMISSION_FAILED';
    const message = err?.message || 'Could not submit order to Printrove.';
    const nextRetryCount = Number(claimed.printrove_retry_count || 0) + 1;
    const isAutoRetryable = Boolean(err?.retryable) || errorCode === 'INSUFFICIENT_CREDITS';
    const backoffMinutes = Math.min(60, 2 ** Math.min(5, nextRetryCount));
    const nextRetryAt =
      isAutoRetryable && nextRetryCount <= 8
        ? new Date(Date.now() + backoffMinutes * 60 * 1000)
        : null;

    await queryImpl(
      `UPDATE orders
       SET printrove_submission_status = 'failed',
           printrove_error_code = $2,
           printrove_last_error = $3,
           printrove_retry_count = $4,
           printrove_next_retry_at = $5,
           updated_at = now()
       WHERE id = $1 AND printrove_order_id IS NULL AND printrove_submission_status = 'submitting'`,
      [claimed.id, String(errorCode).slice(0, 80), String(message).slice(0, 1000), nextRetryCount, nextRetryAt]
    );

    await logSyncEventImpl(
      'order_submit',
      'failed',
      { orderId: claimed.id, errorCode, details: err?.details || null },
      message
    );

    return {
      submitted: false,
      errorCode,
      error: message,
      details: err?.details || null,
    };
  }
}

function mapOrderRowInternal(row) {
  return {
    id: row.id,
    razorpayOrderId: row.razorpay_order_id,
    razorpayPaymentId: row.razorpay_payment_id,
    customerName: row.customer_name || '',
    customerEmail: row.customer_email || '',
    customerPhone: row.customer_phone || '',
    items: row.items || [],
    currency: row.currency || 'INR',
    shippingDetails: row.shipping_details || {},
    shippingAddress: row.shipping_address || '',
  };
}

/* ------------------------------------------------------------------ */
/* Order Status & Tracking Synchronization                             */
/* ------------------------------------------------------------------ */

const FINAL_PRINTROVE_STATUSES = new Set(['delivered', 'cancelled', 'refunded']);

export async function syncOrderStatusFromPrintrove(
  orderId,
  {
    fetchImpl = fetch,
    poolImpl = null,
    queryImpl = query,
    isDatabaseConfiguredImpl = isDatabaseConfigured,
    isPrintroveConfiguredImpl = isPrintroveConfigured,
    assertSchemaReadyImpl = assertPaymentSchemaReady,
    applyOrderPayloadImpl = applyPrintroveOrderPayloadToDb,
  } = {}
) {
  if (!isDatabaseConfiguredImpl() || !isPrintroveConfiguredImpl()) return null;
  await assertSchemaReadyImpl(poolImpl || getPool(), { handoff: true });

  const { rows } = await queryImpl('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) return null;

  if (!order.printrove_order_id && !order.printrove_reference_number) {
    return order;
  }

  let data;
  if (order.printrove_order_id) {
    ({ data } = await printroveRequest(`/external/orders/${order.printrove_order_id}`, { fetchImpl }));
  } else {
    ({ data } = await printroveRequest(
      `/external/orders/lookup?reference=${encodeURIComponent(order.printrove_reference_number)}`,
      { fetchImpl }
    ));
  }

  const pOrder = data?.order;
  if (!pOrder) return order;

  return await applyOrderPayloadImpl(order.id, pOrder, 'submitted', queryImpl);
}

export async function syncOrdersTrackingIfStale(ordersRows = [], { fetchImpl = fetch } = {}) {
  if (!isDatabaseConfigured() || !isPrintroveConfigured() || !Array.isArray(ordersRows)) {
    return ordersRows;
  }

  const now = Date.now();
  const candidates = ordersRows
    .filter((row) => {
      if (!row.printrove_order_id) return false;
      const pStatus = String(row.printrove_status || '').toLowerCase();
      if (FINAL_PRINTROVE_STATUSES.has(pStatus)) return false;
      const lastSynced = row.printrove_synced_at ? new Date(row.printrove_synced_at).getTime() : 0;
      return now - lastSynced >= ORDER_SYNC_STALE_MS;
    })
    .slice(0, 5);

  if (candidates.length === 0) return ordersRows;

  const updatedMap = new Map();
  await runWithConcurrency(candidates, 3, async (row) => {
    try {
      const updated = await syncOrderStatusFromPrintrove(row.id, { fetchImpl });
      if (updated) updatedMap.set(updated.id, updated);
    } catch (err) {
      console.warn(`[Printrove] Failed tracking sync for ${row.id}:`, err?.message || err);
    }
  });

  return ordersRows.map((row) => updatedMap.get(row.id) || row);
}

export async function syncAllActivePrintroveOrders({
  fetchImpl = fetch,
  poolImpl = null,
  queryImpl = query,
  isDatabaseConfiguredImpl = isDatabaseConfigured,
  isPrintroveConfiguredImpl = isPrintroveConfigured,
  assertSchemaReadyImpl = assertPaymentSchemaReady,
  submitOrderImpl = submitOrderToPrintrove,
  syncOrderStatusImpl = syncOrderStatusFromPrintrove,
  logSyncEventImpl = logSyncEvent,
} = {}) {
  if (!isDatabaseConfiguredImpl() || !isPrintroveConfiguredImpl()) {
    return { synced: 0, retried: 0, errors: 0 };
  }
  await assertSchemaReadyImpl(poolImpl || getPool(), { handoff: true });

  let retried = 0;
  if (process.env.VERCEL_ENV !== 'preview') {
    // 1. Retry any eligible failed submissions in non-Preview deployments only
    const retryRes = await queryImpl(
      `SELECT id FROM orders
       WHERE status = 'paid'
         AND payment_status = 'captured'
         AND lifecycle_state = 'PAYMENT_VERIFIED'
         AND refund_status = 'none'
         AND refunded_paise = 0
         AND paid_at IS NOT NULL AND paid_at <= now() AND isfinite(paid_at)
         AND total_inr > 0
         AND UPPER(BTRIM(currency)) = 'INR'
         AND NULLIF(BTRIM(razorpay_order_id), '') IS NOT NULL
         AND NULLIF(BTRIM(razorpay_payment_id), '') IS NOT NULL
         AND printrove_order_id IS NULL
         AND printrove_submission_status = 'failed'
         AND printrove_retry_count < 8
         AND (printrove_next_retry_at IS NULL OR printrove_next_retry_at <= now())
       ORDER BY created_at ASC
       LIMIT 10`
    );

    for (const row of retryRes.rows) {
      const res = await submitOrderImpl(row.id, { forceRetry: true, fetchImpl }).catch(() => null);
      if (res?.submitted) retried += 1;
    }
  }

  // 2. Sync status & tracking for active submitted Printrove orders
  const activeRes = await queryImpl(
    `SELECT id FROM orders
     WHERE printrove_order_id IS NOT NULL
       AND COALESCE(lower(printrove_status), '') NOT IN ('delivered', 'cancelled', 'refunded')
     ORDER BY updated_at ASC
     LIMIT 50`
  );

  let synced = 0;
  let errors = 0;
  await runWithConcurrency(activeRes.rows, 3, async (row) => {
    try {
      await syncOrderStatusImpl(row.id, { fetchImpl });
      synced += 1;
    } catch {
      errors += 1;
    }
  });

  const summary = { synced, retried, errors };
  await queryImpl(
    `UPDATE printrove_settings
     SET last_order_sync_at = now(),
         last_order_sync_status = $1,
         last_order_sync_error = $2
     WHERE id = 'default'`,
    [errors > 0 ? 'partial' : 'success', errors > 0 ? `${errors} order sync call(s) failed` : null]
  ).catch(() => {});
  await logSyncEventImpl('orders', errors > 0 ? 'partial' : 'success', summary);
  return summary;
}

/* ------------------------------------------------------------------ */
/* Printrove Signed Webhooks                                           */
/* ------------------------------------------------------------------ */

export function verifyPrintroveWebhookSignature(rawBody, signatureHeader) {
  const secret = String(process.env.PRINTROVE_WEBHOOK_SECRET || '').trim();
  if (!secret || !rawBody || !signatureHeader) return false;

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  const received = String(signatureHeader).trim().replace(/^sha256=/i, '').toLowerCase();
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export async function handlePrintroveWebhook({
  rawBody,
  signature,
  payload,
  fetchImpl = fetch,
  poolImpl = null,
  queryImpl = query,
  isDatabaseConfiguredImpl = isDatabaseConfigured,
  assertSchemaReadyImpl = assertPaymentSchemaReady,
  syncOrderStatusImpl = syncOrderStatusFromPrintrove,
  logSyncEventImpl = logSyncEvent,
} = {}) {
  const secretConfigured = Boolean(String(process.env.PRINTROVE_WEBHOOK_SECRET || '').trim());
  if (!secretConfigured) {
    throw new PrintroveConfigError('PRINTROVE_WEBHOOK_SECRET is not configured on the server.');
  }

  if (!verifyPrintroveWebhookSignature(rawBody, signature)) {
    throw new PrintroveApiError('Invalid Printrove webhook signature.', 401, 'INVALID_SIGNATURE');
  }

  const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  let event;
  try {
    event = payload || (typeof rawText === 'string' && rawText ? JSON.parse(rawText) : {});
  } catch {
    throw new PrintroveApiError('Invalid Printrove webhook JSON payload.', 400, 'INVALID_PAYLOAD');
  }
  const eventId = String(event?.event_id || '').trim();
  const eventType = String(event?.event || 'unknown').trim();
  const data = event?.data || {};

  if (!isDatabaseConfiguredImpl()) {
    throw new PrintroveApiError('Database must be configured to process Printrove webhooks.', 503, 'DB_NOT_CONFIGURED');
  }

  await assertSchemaReadyImpl(poolImpl || getPool(), { handoff: true });

  if (eventId) {
    const dedup = await queryImpl(
      `INSERT INTO webhook_events (id, provider, event_type, payload)
       VALUES ($1, 'printrove', $2, $3)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [`printrove:${eventId}`, eventType, JSON.stringify(event)]
    );

    if (dedup.rows.length === 0) {
      return { accepted: true, duplicate: true, eventId, eventType };
    }
  }

  // Locate matching Trevori order by printrove_order_id or reference_number.
  if (data.order_id || data.reference_number) {
    const match = await queryImpl(
      `SELECT id FROM orders
       WHERE printrove_order_id = $1 OR id = $2 OR printrove_reference_number = $2
       LIMIT 1`,
      [data.order_id ? Number(data.order_id) : -1, data.reference_number ? String(data.reference_number) : '']
    );

    const orderRow = match.rows[0];
    if (orderRow) {
      // Pull authoritative latest order state from Printrove so out-of-order webhooks never regress status.
      try {
        await syncOrderStatusImpl(orderRow.id, { fetchImpl });
      } catch (err) {
        // Fallback: apply webhook fields directly if Printrove GET temporarily fails
        const nextPrintroveStatus = data.to_status || data.status || null;
        const mapped = mapPrintroveStatusToTrevori(nextPrintroveStatus);
        await queryImpl(
          `UPDATE orders
           SET printrove_status = COALESCE($2, printrove_status),
               tracking_number = COALESCE(NULLIF($3, ''), tracking_number),
               printrove_tracking_url = COALESCE(NULLIF($4, ''), printrove_tracking_url),
               status = CASE
                 WHEN status IN ('cancelled', 'failed', 'refunded', 'refund_pending', 'partially_refunded') THEN status
                 WHEN $5::text IS NOT NULL AND $5::text <> '' THEN $5::text
                 ELSE status
               END,
               printrove_synced_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [
            orderRow.id,
            nextPrintroveStatus,
            data.tracking_number || null,
            data.tracking_url || null,
            mapped,
          ]
        );
        console.warn('[Printrove Webhook] Fallback status applied:', err?.message || err);
      }

      await logSyncEventImpl('webhook', 'success', {
        eventId,
        eventType,
        orderId: orderRow.id,
        toStatus: data.to_status || data.status || null,
      });

      return { accepted: true, duplicate: false, orderId: orderRow.id, eventId, eventType };
    }
  }

  return { accepted: true, duplicate: false, orderId: null, eventId, eventType };
}

/* ------------------------------------------------------------------ */
/* Admin Operations: Products, Designs, Catalog Creator & Logs         */
/* ------------------------------------------------------------------ */

export async function getAdminPrintroveProducts() {
  if (!isDatabaseConfigured()) {
    const products = await fetchPrintroveStoreProducts(undefined, false);
    return products;
  }
  await ensureSchema();
  const { rows } = await query(
    `SELECT * FROM printrove_products
     ORDER BY is_active DESC, sort_order ASC, printrove_product_id DESC`
  );
  if (rows.length === 0 && isPrintroveConfigured()) {
    const res = await syncPrintroveCatalogToDb({ reason: 'admin_initial_load' }).catch(() => null);
    if (res?.allProducts) return res.allProducts;
  }
  return rows.map((row) => mergeTrevoriRowIntoProduct(row.product_payload || {}, row));
}

export async function getAdminPrintroveDesigns({ syncFirst = false, fetchImpl = fetch } = {}) {
  if (syncFirst && isPrintroveConfigured()) {
    await fetchPrintroveDesigns(undefined, { fetchImpl });
  }
  if (!isDatabaseConfigured()) {
    return await fetchPrintroveDesigns(undefined, { fetchImpl });
  }
  await ensureSchema();
  const { rows } = await query(`SELECT * FROM printrove_designs ORDER BY id DESC`);
  if (rows.length === 0 && isPrintroveConfigured()) {
    const fetched = await fetchPrintroveDesigns(undefined, { fetchImpl });
    return fetched;
  }
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    width: r.width,
    height: r.height,
    extension: r.extension,
    original_url: r.original_url,
    thumbnail_url: r.thumbnail_url,
    linkedProductIds: Array.isArray(r.linked_product_ids) ? r.linked_product_ids : [],
    syncedAt: r.synced_at,
  }));
}

export async function updateTrevoriProductSettings(productId, patch = {}) {
  if (!isDatabaseConfigured()) {
    throw new PrintroveApiError('Database must be configured to update product overrides.', 503, 'DB_NOT_CONFIGURED');
  }
  await ensureSchema();

  const allowedStatus = new Set(['published', 'draft', 'archived']);
  const updates = [];
  const params = [productId];
  let idx = 2;

  if (patch.publicationStatus !== undefined) {
    const nextStatus = String(patch.publicationStatus).trim().toLowerCase();
    if (!allowedStatus.has(nextStatus)) {
      throw new PrintroveApiError('publicationStatus must be published, draft, or archived.', 400, 'INVALID_STATUS');
    }
    updates.push(`publication_status = $${idx}`);
    params.push(nextStatus);
    idx += 1;
  }

  if (patch.customTitle !== undefined) {
    updates.push(`custom_title = $${idx}`);
    params.push(patch.customTitle ? String(patch.customTitle).trim().slice(0, 200) : null);
    idx += 1;
  }

  if (patch.customPriceINR !== undefined) {
    const val = patch.customPriceINR === null || patch.customPriceINR === '' ? null : Number(patch.customPriceINR);
    if (val !== null && (!Number.isFinite(val) || val <= 0)) {
      throw new PrintroveApiError('customPriceINR must be a positive INR amount or null.', 400, 'INVALID_PRICE');
    }
    updates.push(`custom_price_inr = $${idx}`);
    params.push(val !== null ? Math.round(val) : null);
    idx += 1;
  }

  if (patch.customSeoTitle !== undefined) {
    updates.push(`custom_seo_title = $${idx}`);
    params.push(patch.customSeoTitle ? String(patch.customSeoTitle).trim().slice(0, 200) : null);
    idx += 1;
  }

  if (patch.customSeoDescription !== undefined) {
    updates.push(`custom_seo_description = $${idx}`);
    params.push(patch.customSeoDescription ? String(patch.customSeoDescription).trim().slice(0, 500) : null);
    idx += 1;
  }

  if (patch.isFeatured !== undefined) {
    updates.push(`is_featured = $${idx}`);
    params.push(Boolean(patch.isFeatured));
    idx += 1;
  }

  if (patch.sortOrder !== undefined) {
    const orderVal = Number(patch.sortOrder);
    updates.push(`sort_order = $${idx}`);
    params.push(Number.isFinite(orderVal) ? Math.round(orderVal) : 0);
    idx += 1;
  }

  if (updates.length === 0) {
    const existing = await query(`SELECT * FROM printrove_products WHERE id = $1 LIMIT 1`, [productId]);
    if (!existing.rows[0]) throw new PrintroveApiError('Product not found.', 404, 'PRODUCT_NOT_FOUND');
    return mergeTrevoriRowIntoProduct(existing.rows[0].product_payload || {}, existing.rows[0]);
  }

  const { rows } = await query(
    `UPDATE printrove_products
     SET ${updates.join(', ')}, synced_at = synced_at
     WHERE id = $1
     RETURNING *`,
    params
  );

  if (!rows[0]) {
    throw new PrintroveApiError('Printrove product not found.', 404, 'PRODUCT_NOT_FOUND');
  }

  invalidatePrintroveMemoryCache();
  await logSyncEvent('product_override', 'success', { productId, fields: Object.keys(patch) });
  return mergeTrevoriRowIntoProduct(rows[0].product_payload || {}, rows[0]);
}

export async function refreshSinglePrintroveProduct(idOrPrintroveId, { fetchImpl = fetch } = {}) {
  if (!isPrintroveConfigured()) throw new PrintroveConfigError();
  const str = String(idOrPrintroveId || '').trim();
  const numericId = Number(str.replace(/^printrove-/, ''));
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new PrintroveApiError('Invalid Printrove product ID.', 400, 'INVALID_PRODUCT_ID');
  }

  const [{ data }, settings, categoryByParentMap] = await Promise.all([
    printroveRequest(`/external/products/${numericId}`, { fetchImpl }),
    getPrintroveSettings(),
    resolveCategoryByParentMap({ fetchImpl }),
  ]);

  const fullProd = data?.product;
  if (!fullProd) {
    throw new PrintroveApiError('Product not returned by Printrove API.', 404, 'PRODUCT_NOT_FOUND');
  }

  const parentId = fullProd.product?.id ? Number(fullProd.product.id) : null;
  const inventoryMap = new Map();
  const variantInventoryMap = new Map();
  const parentDetailMap = new Map();

  if (parentId) {
    const invRes = await printroveRequest(`/external/inventory?product_id=${parentId}`, { fetchImpl }).catch(() => null);
    if (invRes?.data?.product) {
      inventoryMap.set(parentId, invRes.data.product);
      for (const iv of invRes.data.product.variants || []) {
        if (iv?.id) variantInventoryMap.set(`${parentId}:${iv.id}`, iv);
      }
    }
    const catId = categoryByParentMap.get(parentId);
    if (catId) {
      const catRes = await printroveRequest(`/external/categories/${catId}/products/${parentId}`, { fetchImpl }).catch(() => null);
      for (const cv of catRes?.data?.product?.variants || []) {
        if (cv?.id) parentDetailMap.set(`${parentId}:${cv.id}`, cv);
      }
    }
  }

  const dbId = `printrove-${numericId}`;
  let existingRow = null;
  if (isDatabaseConfigured()) {
    await ensureSchema();
    const res = await query(`SELECT * FROM printrove_products WHERE id = $1 LIMIT 1`, [dbId]);
    existingRow = res.rows[0] || null;
  }

  const mapped = mapPrintroveProduct(fullProd, {
    inventoryMap,
    variantInventoryMap,
    parentDetailMap,
    categoryByParentMap,
    settings,
    existingRow,
  });

  if (isDatabaseConfigured()) {
    await upsertMappedProductToDb(mapped, existingRow);
    const updatedRes = await query(`SELECT * FROM printrove_products WHERE id = $1 LIMIT 1`, [dbId]);
    existingRow = updatedRes.rows[0] || existingRow;
  }

  invalidatePrintroveMemoryCache();
  await logSyncEvent('product_refresh', 'success', { id: dbId, printroveProductId: numericId });
  return mergeTrevoriRowIntoProduct(mapped, existingRow);
}

export async function getPrintroveCatalogTree({ fetchImpl = fetch } = {}) {
  if (!isPrintroveConfigured()) throw new PrintroveConfigError();
  const { data } = await printroveRequest('/external/categories', { fetchImpl });
  const categories = Array.isArray(data?.categories) ? data.categories : [];

  const enriched = await runWithConcurrency(categories, 4, async (cat) => {
    const detail = await printroveRequest(`/external/categories/${cat.id}`, { fetchImpl }).catch(() => null);
    const products = Array.isArray(detail?.data?.products)
      ? detail.data.products
      : Array.isArray(detail?.data?.category?.products)
        ? detail.data.category.products
        : [];
    return {
      ...cat,
      products,
    };
  });

  return enriched;
}

export async function getPrintroveCatalogProductDetail(categoryId, productId, { fetchImpl = fetch } = {}) {
  if (!isPrintroveConfigured()) throw new PrintroveConfigError();
  const [{ data }, invRes] = await Promise.all([
    printroveRequest(`/external/categories/${categoryId}/products/${productId}`, { fetchImpl }),
    printroveRequest(`/external/inventory?product_id=${productId}`, { fetchImpl }).catch(() => null),
  ]);

  const invById = new Map(
    (invRes?.data?.product?.variants || []).map((v) => [Number(v.id), v])
  );
  const product = data?.product || {};
  if (Array.isArray(product.variants)) {
    product.variants = product.variants.map((v) => {
      const iv = invById.get(Number(v.id));
      return {
        ...v,
        in_stock: iv ? iv.in_stock !== false : v.stock_status !== 'out_of_stock',
        restock_date: iv?.restock_date || null,
      };
    });
  }
  return product;
}

export async function uploadPrintroveDesign(
  { url, name, fileBuffer, filename, mimeType } = {},
  { fetchImpl = fetch } = {}
) {
  if (!isPrintroveConfigured()) throw new PrintroveConfigError();

  let design = null;
  if (fileBuffer && Buffer.isBuffer(fileBuffer)) {
    const form = new FormData();
    const blob = new Blob([fileBuffer], { type: mimeType || 'image/png' });
    form.append('file', blob, filename || 'design.png');
    const { data } = await printroveRequest('/external/designs', {
      method: 'POST',
      body: form,
      fetchImpl,
      timeoutMs: 30_000,
    });
    design = data?.design || data;
  } else if (url && /^https?:\/\//i.test(String(url).trim())) {
    const { data } = await printroveRequest('/external/designs/url', {
      method: 'POST',
      body: {
        url: String(url).trim(),
        ...(name ? { name: String(name).trim().slice(0, 200) } : {}),
      },
      fetchImpl,
      timeoutMs: 30_000,
    });
    design = data?.design || data;
  } else {
    throw new PrintroveApiError('Either an image URL or image file is required to upload a design.', 400, 'DESIGN_INPUT_REQUIRED');
  }

  if (design && isDatabaseConfigured()) {
    await persistDesignsToDb([design], []).catch(() => {});
  }
  await logSyncEvent('design_upload', 'success', { designId: design?.id, name: design?.name });
  return design;
}

export async function createPrintroveProductFromDesign(
  {
    name,
    catalogProductId,
    variantIds,
    variants,
    skuPrefix,
    design,
    designId,
    printType,
    isPlain = false,
    autoPublish,
  } = {},
  { fetchImpl = fetch } = {}
) {
  if (!isPrintroveConfigured()) throw new PrintroveConfigError();
  const cleanName = String(name || '').trim().slice(0, 255);
  const parentId = Number(catalogProductId);
  if (!cleanName) throw new PrintroveApiError('Product name is required.', 400, 'VALIDATION_ERROR');
  if (!Number.isInteger(parentId) || parentId <= 0) {
    throw new PrintroveApiError('catalogProductId (Printrove blank product id) is required.', 400, 'VALIDATION_ERROR');
  }

  const stamp = Date.now().toString(36).toUpperCase();
  const cleanPrefix = String(skuPrefix || cleanName.replace(/[^A-Z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 12) || 'TRV')
    .toUpperCase();

  let payloadVariants = Array.isArray(variants) ? variants : [];
  if (payloadVariants.length === 0 && Array.isArray(variantIds)) {
    payloadVariants = variantIds.map((vid) => ({
      product_id: Number(vid),
      sku: `${cleanPrefix}-${parentId}-${vid}-${stamp}`,
    }));
  } else {
    payloadVariants = payloadVariants.map((v, idx) => ({
      product_id: Number(v.product_id || v.id),
      sku: String(v.sku || `${cleanPrefix}-${parentId}-${v.product_id || v.id || idx}-${stamp}`).trim(),
    }));
  }

  if (payloadVariants.length === 0) {
    throw new PrintroveApiError('At least one blank variant must be selected.', 400, 'VALIDATION_ERROR');
  }

  let resolvedDesign = design;
  if (!isPlain && !resolvedDesign && designId) {
    resolvedDesign = {
      front: {
        id: Number(designId),
        dimensions: { width: 1200, height: 1200, top: 200, left: 200 },
      },
    };
  }

  const body = {
    name: cleanName,
    product_id: parentId,
    variants: payloadVariants,
    is_plain: Boolean(isPlain),
    ...(!isPlain && resolvedDesign ? { design: resolvedDesign } : {}),
    ...(!isPlain && printType ? { print_type: String(printType).trim().toUpperCase() } : {}),
  };

  const { data } = await printroveRequest('/external/products', {
    method: 'POST',
    body,
    fetchImpl,
    timeoutMs: 30_000,
  });

  const created = data?.product;
  if (!created?.id) {
    throw new PrintroveApiError('Printrove did not return the created product ID.', 502, 'CREATE_PRODUCT_FAILED', data);
  }

  // Immediately refresh & persist the newly created Printrove product into Postgres.
  const syncedProduct = await refreshSinglePrintroveProduct(created.id, { fetchImpl });

  if (typeof autoPublish === 'boolean' && isDatabaseConfigured()) {
    await updateTrevoriProductSettings(syncedProduct.id, {
      publicationStatus: autoPublish ? 'published' : 'draft',
    });
    syncedProduct.publicationStatus = autoPublish ? 'published' : 'draft';
  }

  await logSyncEvent('product_create', 'success', {
    printroveProductId: created.id,
    name: cleanName,
    variantsCount: payloadVariants.length,
  });

  return syncedProduct;
}

export async function updatePrintroveLibraryProduct(printroveProductId, patch = {}, { fetchImpl = fetch } = {}) {
  if (!isPrintroveConfigured()) throw new PrintroveConfigError();
  const numericId = Number(String(printroveProductId || '').replace(/^printrove-/, ''));
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new PrintroveApiError('Valid Printrove product ID is required.', 400, 'INVALID_PRODUCT_ID');
  }

  const body = {};
  if (patch.name) body.name = String(patch.name).trim().slice(0, 255);
  if (Array.isArray(patch.variants) && patch.variants.length > 0) {
    body.variants = patch.variants.map((v) => ({
      id: Number(v.id),
      sku: String(v.sku || '').trim(),
    }));
  }

  await printroveRequest(`/external/products/${numericId}`, {
    method: 'PATCH',
    body,
    fetchImpl,
  });

  return await refreshSinglePrintroveProduct(numericId, { fetchImpl });
}

export async function getPrintroveSyncLogs(limit = 50) {
  if (!isDatabaseConfigured()) return [];
  await ensureSchema();
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const { rows } = await query(
    `SELECT id, sync_type, status, summary, error_message, created_at
     FROM printrove_sync_logs
     ORDER BY created_at DESC
     LIMIT $1`,
    [safeLimit]
  );
  return rows;
}

export async function testPrintroveConnection({ fetchImpl = fetch } = {}) {
  const overview = await getPrintroveAccountOverview({ fetchImpl });
  await logSyncEvent(
    'connection_test',
    overview.connected ? 'success' : 'failed',
    {
      connected: overview.connected,
      merchantId: overview.merchantId,
      billingReady: overview.billingReady,
      billingMissing: overview.billingMissing,
    },
    overview.connected ? null : overview.error || 'Connection test failed'
  );
  return overview;
}

export async function cancelPrintroveOrder(
  orderId,
  reason = 'Cancelled by merchant admin',
  {
    fetchImpl = fetch,
    poolImpl = null,
    queryImpl = query,
    isDatabaseConfiguredImpl = isDatabaseConfigured,
    isPrintroveConfiguredImpl = isPrintroveConfigured,
    assertSchemaReadyImpl = assertPaymentSchemaReady,
    logSyncEventImpl = logSyncEvent,
  } = {}
) {
  if (!isDatabaseConfiguredImpl() || !isPrintroveConfiguredImpl()) {
    throw new PrintroveConfigError('Database and Printrove credentials are required.');
  }
  await assertSchemaReadyImpl(poolImpl || getPool(), { handoff: true });
  const { rows } = await queryImpl(`SELECT * FROM orders WHERE id = $1 LIMIT 1`, [orderId]);
  const order = rows[0];
  if (!order) throw new PrintroveApiError('Order not found.', 404, 'ORDER_NOT_FOUND');

  if (!order.printrove_order_id) {
    await queryImpl(
      `UPDATE orders
       SET status = 'cancelled', printrove_submission_status = 'skipped', updated_at = now()
       WHERE id = $1`,
      [orderId]
    );
    return { cancelled: true, localOnly: true };
  }

  const { data } = await printroveRequest(`/external/orders/${order.printrove_order_id}/cancel`, {
    method: 'POST',
    body: { reason: String(reason || 'Cancelled by Trevori Admin').slice(0, 250) },
    fetchImpl,
  });

  await queryImpl(
    `UPDATE orders
     SET printrove_status = 'cancelled',
         status = 'cancelled',
         printrove_synced_at = now(),
         updated_at = now()
     WHERE id = $1`,
    [orderId]
  );

  await logSyncEventImpl('order_cancel', 'success', {
    orderId,
    printroveOrderId: order.printrove_order_id,
    message: data?.message || 'Cancelled',
  });

  return { cancelled: true, printroveOrderId: order.printrove_order_id, message: data?.message };
}
