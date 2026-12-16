import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePreviewDatabaseDiagnostic } from './previewDatabaseDiagnostic.mjs';

const secret = 'a'.repeat(32);
const env = {
  VERCEL_ENV: 'preview',
  CRON_SECRET: secret,
  PREVIEW_DATABASE_URL: 'postgresql://user:password@ep-crimson-bar-bixrdijb-pooler.us-east-1.aws.neon.tech/db',
};

async function invoke(overrides = {}, authorization = 'Bearer ' + secret, method = 'POST', makeClient = () => { throw Error('unexpected connection'); }) {
  const headers = {};
  const res = { setHeader(k, v) { headers[k] = v; }, end(body) { this.body = JSON.parse(body); } };
  await handlePreviewDatabaseDiagnostic({ method, headers: { authorization } }, res, { env: { ...env, ...overrides }, makeClient });
  return { status: res.statusCode, body: res.body, headers };
}

test('requires Preview, POST, and a configured strong bearer secret', async () => {
  assert.equal((await invoke({ VERCEL_ENV: 'production' })).status, 404);
  assert.equal((await invoke({}, undefined, 'GET')).status, 404);
  assert.equal((await invoke({ CRON_SECRET: '' })).status, 401);
  assert.equal((await invoke({ CRON_SECRET: 'short' }, 'Bearer short')).status, 401);
  assert.equal((await invoke({}, 'Bearer wrong')).status, 401);
});

test('missing or mismatched URLs never connect, including deceptive hosts', async () => {
  let connected = false;
  for (const url of ['', 'invalid', 'postgresql://u:p@ep-frosty-band-bi69hqpm.us.neon.tech/db',
    'postgresql://u:p@ep-crimson-bar-bixrdijb.neon.tech.evil.test/db',
    'postgresql://u:p@ep-crimson-bar-bixrdijb.us.neon.tech/db?host=production.test']) {
    const result = await invoke({ PREVIEW_DATABASE_URL: url }, undefined, 'POST', () => { connected = true; });
    assert.equal(result.status, 503);
    assert.equal(result.body.endpointMatches, false);
  }
  assert.equal(connected, false);
});

test('runs only the identity SELECT and closes the connection', async () => {
  const calls = [];
  const result = await invoke({}, undefined, 'POST', () => ({
    async connect() { calls.push('connect'); },
    async query(sql) { calls.push(sql); return { rows: [{ current_database: 'neondb', current_user: 'app' }] }; },
    async end() { calls.push('end'); },
  }));
  assert.deepEqual(calls, ['connect', 'SELECT current_database(), current_user', 'end']);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { endpointMatches: true, database: 'neondb', role: 'app', identityVerified: true });
  assert.match(result.headers['Cache-Control'], /no-store/);
});

test('connection errors are sanitized and client is closed', async () => {
  let closed = false;
  const result = await invoke({}, undefined, 'POST', () => ({
    async connect() { throw Error(env.PREVIEW_DATABASE_URL); },
    async end() { closed = true; },
  }));
  assert.equal(result.status, 503);
  assert.equal(result.body.identityVerified, false);
  assert.doesNotMatch(JSON.stringify(result.body), /password|postgresql|neon.tech/);
  assert.equal(closed, true);
});
