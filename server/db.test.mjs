import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DatabaseNotConfiguredError,
  getDatabaseUrl,
  isDatabaseConfigured,
  verifyDatabaseIdentity,
  getVerifiedDatabaseIdentity,
} from './db.mjs';

const PREVIEW_URL = 'postgresql://preview-secret-user:preview-secret-password@db.example.test/trevori_preview';
const PRODUCTION_URL = 'postgresql://production-secret-user:production-secret-password@db.example.test/trevori_prod';

test('Preview accepts only PREVIEW_DATABASE_URL', () => {
  assert.equal(getDatabaseUrl({ VERCEL_ENV: 'preview', PREVIEW_DATABASE_URL: PREVIEW_URL }), PREVIEW_URL);
});

test('Preview never falls back to Production or shared PostgreSQL URLs', () => {
  for (const key of ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL']) {
    assert.throws(
      () => getDatabaseUrl({ VERCEL_ENV: 'preview', [key]: PRODUCTION_URL }),
      (error) => error instanceof DatabaseNotConfiguredError && !error.message.includes('production-secret-password')
    );
  }
  assert.throws(
    () => getDatabaseUrl({ VERCEL_ENV: 'preview', PREVIEW_DATABASE_URL: PREVIEW_URL, DATABASE_URL: PREVIEW_URL }),
    /Conflicting database configuration in Preview/
  );
});

test('Production requires DATABASE_URL and rejects Preview-only configuration', () => {
  assert.equal(getDatabaseUrl({ VERCEL_ENV: 'production', DATABASE_URL: PRODUCTION_URL }), PRODUCTION_URL);
  assert.throws(
    () => getDatabaseUrl({ VERCEL_ENV: 'production', PREVIEW_DATABASE_URL: PREVIEW_URL }),
    /Conflicting database configuration in Production/
  );
  assert.throws(
    () => getDatabaseUrl({ VERCEL_ENV: 'production', POSTGRES_URL: PRODUCTION_URL }),
    /Production database is not configured/
  );
});

test('missing and conflicting deployed configuration fails closed with sanitized errors', () => {
  assert.throws(() => getDatabaseUrl({ VERCEL_ENV: 'preview' }), (error) => {
    assert.ok(error instanceof DatabaseNotConfiguredError);
    assert.match(error.message, /PREVIEW_DATABASE_URL/);
    assert.doesNotMatch(error.message, /postgresql|password|secret/i);
    return true;
  });
  assert.throws(() => getDatabaseUrl({
    VERCEL_ENV: 'production',
    DATABASE_URL: PRODUCTION_URL,
    POSTGRES_URL: PREVIEW_URL,
  }), /Conflicting database URLs in Production/);
  assert.throws(() => isDatabaseConfigured({ VERCEL_ENV: 'preview' }), /PREVIEW_DATABASE_URL/);
});

test('local and test environments retain DATABASE_URL and existing alias behavior', () => {
  assert.equal(getDatabaseUrl({ DATABASE_URL: PRODUCTION_URL, POSTGRES_URL: PREVIEW_URL }), PRODUCTION_URL);
  assert.equal(getDatabaseUrl({ POSTGRES_URL: PREVIEW_URL }), PREVIEW_URL);
  assert.equal(getDatabaseUrl({ POSTGRES_PRISMA_URL: PREVIEW_URL }), PREVIEW_URL);
  assert.equal(isDatabaseConfigured({}), false);
});

test('database identity verification returns only sanitized database and role metadata', async () => {
  const client = {
    async query(sql) {
      assert.match(sql, /current_database\(\)/);
      assert.match(sql, /current_user/);
      return { rows: [{ database_name: 'trevori_preview', database_role: 'trevori_preview_app' }] };
    },
  };
  const identity = await verifyDatabaseIdentity(client);
  assert.deepEqual(identity, { databaseName: 'trevori_preview', databaseRole: 'trevori_preview_app' });
  assert.deepEqual(getVerifiedDatabaseIdentity(client), identity);
  assert.doesNotMatch(JSON.stringify(identity), /secret|password|postgresql|db\.example/i);
});

test('database identity query failures fail closed without forwarding driver details', async () => {
  const client = { async query() { throw new Error(`connection failed ${PRODUCTION_URL}`); } };
  await assert.rejects(() => verifyDatabaseIdentity(client), (error) => {
    assert.ok(error instanceof DatabaseNotConfiguredError);
    assert.match(error.message, /identity verification failed/);
    assert.doesNotMatch(error.message, /production-secret-password|postgresql|db\.example/i);
    return true;
  });
});
