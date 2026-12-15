export const TREVORI_ORIGIN = 'https://www.trevori.store';

export const CRON_ENDPOINTS = Object.freeze({
  '*/5 * * * *': '/api/cron/email-outbox',
  '0 5 * * *': '/api/cron/payments-reconcile',
  '0 6 * * *': '/api/cron/fulfillment-retry',
});

export const REQUEST_TIMEOUT_MS = 55_000;

export function routeForCron(cron) {
  return CRON_ENDPOINTS[String(cron || '').trim()] || null;
}

function safeLog(logger, level, message, fields) {
  const target = logger?.[level] || logger?.error;
  if (typeof target === 'function') target.call(logger, message, fields);
}

async function responseReportedFailure(response) {
  const contentType = response.headers?.get?.('content-type') || '';
  if (!contentType.includes('application/json')) return false;
  try {
    const body = await response.json();
    return Boolean(body && typeof body === 'object' && body.ok === false);
  } catch {
    return false;
  }
}

export async function invokeCronEndpoint({
  cron,
  env,
  fetchImpl = fetch,
  logger = console,
  origin = TREVORI_ORIGIN,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  const schedule = String(cron || '').trim();
  const path = routeForCron(schedule);
  if (!path) {
    safeLog(logger, 'warn', 'trevori-cron: unknown schedule', { schedule });
    return { ok: false, reason: 'unmapped_schedule', schedule };
  }

  const secret = env?.CRON_SECRET;
  if (typeof secret !== 'string' || secret.length === 0) {
    safeLog(logger, 'error', 'trevori-cron: CRON_SECRET is not configured', { schedule, path });
    return { ok: false, reason: 'missing_secret', schedule, path };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${origin}${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${secret}` },
      signal: controller.signal,
    });

    if (!response.ok) {
      safeLog(logger, 'error', 'trevori-cron: endpoint returned non-2xx', {
        schedule,
        path,
        status: response.status,
      });
      return { ok: false, reason: 'http_error', schedule, path, status: response.status };
    }

    if (await responseReportedFailure(response)) {
      safeLog(logger, 'error', 'trevori-cron: endpoint reported failure', {
        schedule,
        path,
        status: response.status,
      });
      return { ok: false, reason: 'endpoint_failed', schedule, path, status: response.status };
    }

    return { ok: true, schedule, path, status: response.status };
  } catch (error) {
    const timedOut = controller.signal.aborted;
    const errorName = error && typeof error.name === 'string' ? error.name : 'UnknownError';
    safeLog(logger, 'error', timedOut ? 'trevori-cron: request timed out' : 'trevori-cron: request failed', {
      schedule,
      path,
      reason: timedOut ? 'timeout' : 'network_error',
      errorName,
    });
    return {
      ok: false,
      reason: timedOut ? 'timeout' : 'network_error',
      schedule,
      path,
      errorName,
    };
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async scheduled(event, env, ctx) {
    const task = invokeCronEndpoint({ cron: event?.cron, env });
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
      return;
    }
    await task;
  },
};
