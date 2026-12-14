import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CRON_ENDPOINTS, invokeCronEndpoint, routeForCron } from '../src/index.js';

const TEST_ORIGIN = 'https://trevori.test';
const TEST_SECRET = 'unit-test-cron-secret-not-real';

function loggerStub() {
  const entries = [];
  const push = (level) => (...args) => entries.push({ level, args });
  return { entries, info: push('info'), warn: push('warn'), error: push('error') };
}

test('cron schedules map to the three migrated endpoints', () => {
  assert.equal(routeForCron('*/5 * * * *'), '/api/cron/email-outbox');
  assert.equal(routeForCron('0 5 * * *'), '/api/cron/payments-reconcile');
  assert.equal(routeForCron('0 6 * * *'), '/api/cron/fulfillment-retry');
  assert.equal(routeForCron('0 3 * * *'), null);
});

test('vercel.json retains only the two Hobby-compatible daily crons', async () => {
  const vercel = JSON.parse(await readFile(new URL('../../../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(vercel.crons, [
    { path: '/api/cron/backup', schedule: '0 3 * * *' },
    { path: '/api/cron/printrove-sync', schedule: '0 4 * * *' },
  ]);
});

test('wrangler.toml declares the migrated schedules', async () => {
  const wrangler = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
  for (const schedule of Object.keys(CRON_ENDPOINTS)) {
    assert.ok(wrangler.includes(`"${schedule}"`), `missing Workers cron trigger ${schedule}`);
  }
});

test('invokes the mapped endpoint with a Bearer secret and logs no credentials', async () => {
  const logger = loggerStub();
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const result = await invokeCronEndpoint({
    cron: '*/5 * * * *',
    env: { CRON_SECRET: TEST_SECRET },
    fetchImpl,
    logger,
    origin: TEST_ORIGIN,
  });

  assert.equal(result.ok, true);
  assert.equal(seen.url, `${TEST_ORIGIN}/api/cron/email-outbox`);
  assert.equal(seen.init.method, 'GET');
  assert.equal(seen.init.headers.Authorization, `Bearer ${TEST_SECRET}`);
  assert.ok(seen.init.signal instanceof AbortSignal);
  assert.equal(logger.entries.length, 0);
});

test('non-2xx responses are logged safely without auth headers or secrets', async () => {
  const logger = loggerStub();
  const result = await invokeCronEndpoint({
    cron: '0 5 * * *',
    env: { CRON_SECRET: TEST_SECRET },
    fetchImpl: async () => new Response('upstream down', { status: 503 }),
    logger,
    origin: TEST_ORIGIN,
  });

  assert.deepEqual(
    { ok: result.ok, reason: result.reason, path: result.path, status: result.status },
    { ok: false, reason: 'http_error', path: '/api/cron/payments-reconcile', status: 503 }
  );
  const logs = JSON.stringify(logger.entries);
  assert.match(logs, /endpoint returned non-2xx/);
  assert.match(logs, /503/);
  assert.equal(logs.includes(TEST_SECRET), false);
  assert.equal(/authorization|bearer/i.test(logs), false);
});

test('a 2xx response with ok:false is treated as a failure', async () => {
  const logger = loggerStub();
  const result = await invokeCronEndpoint({
    cron: '*/5 * * * *',
    env: { CRON_SECRET: TEST_SECRET },
    fetchImpl: async () => new Response(JSON.stringify({ ok: false, auth: { ok: false } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
    logger,
    origin: TEST_ORIGIN,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'endpoint_failed');
  assert.match(JSON.stringify(logger.entries), /endpoint reported failure/);
});

test('network errors are handled without logging the error message or secret', async () => {
  const logger = loggerStub();
  const result = await invokeCronEndpoint({
    cron: '0 6 * * *',
    env: { CRON_SECRET: TEST_SECRET },
    fetchImpl: async () => {
      throw new TypeError(`network failed with ${TEST_SECRET}`);
    },
    logger,
    origin: TEST_ORIGIN,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'network_error');
  assert.equal(result.errorName, 'TypeError');
  const logs = JSON.stringify(logger.entries);
  assert.match(logs, /request failed/);
  assert.equal(logs.includes(TEST_SECRET), false);
  assert.equal(logs.includes('network failed with'), false);
});

test('requests abort at the configured timeout', async () => {
  const logger = loggerStub();
  const result = await invokeCronEndpoint({
    cron: '*/5 * * * *',
    env: { CRON_SECRET: TEST_SECRET },
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }),
    logger,
    origin: TEST_ORIGIN,
    timeoutMs: 10,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'timeout');
  assert.match(JSON.stringify(logger.entries), /request timed out/);
});

test('missing CRON_SECRET fails closed without making a request', async () => {
  const logger = loggerStub();
  let called = false;
  const result = await invokeCronEndpoint({
    cron: '*/5 * * * *',
    env: {},
    fetchImpl: async () => {
      called = true;
      return new Response(null, { status: 200 });
    },
    logger,
    origin: TEST_ORIGIN,
  });

  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing_secret');
  assert.match(JSON.stringify(logger.entries), /CRON_SECRET is not configured/);
});

test('unknown schedules are rejected without secrets or requests', async () => {
  const logger = loggerStub();
  let called = false;
  const result = await invokeCronEndpoint({
    cron: '0 3 * * *',
    env: { CRON_SECRET: TEST_SECRET },
    fetchImpl: async () => {
      called = true;
      return new Response(null, { status: 200 });
    },
    logger,
    origin: TEST_ORIGIN,
  });

  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unmapped_schedule');
  assert.match(JSON.stringify(logger.entries), /unknown schedule/);
});
