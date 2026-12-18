import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertPaymentSchemaReady, PaymentSchemaNotReadyError } from './paymentSchema.mjs';

test('catalog errors fail closed and release the connection', async () => {
  let released = false;
  const pool = { async connect() { return {
    async query(sql) { assert.match(sql, /^SELECT /); throw new Error('sensitive driver details'); },
    release() { released = true; },
  }; } };
  await assert.rejects(() => assertPaymentSchemaReady(pool), e =>
    e instanceof PaymentSchemaNotReadyError && e.status === 503 && !e.message.includes('sensitive'));
  assert.equal(released, true);
});

test('router, payment flow, and shopify sync cannot invoke schema initialization', () => {
  for (const file of ['apiRouter.mjs', 'paymentFlow.mjs', 'paymentSchema.mjs', 'shopify.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\bensureSchema\s*\(/);
  }
});

test('all payment, admin printrove, and shopify webhook paths gate persistence and remove unsafe auto-submission', () => {
  const router = readFileSync(new URL('./apiRouter.mjs', import.meta.url), 'utf8');
  for (const [name, operation] of [
    ['handleCreateOrder', 'resolveAuthoritativeLineItems('],
    ['handleVerifyPayment', 'confirmCapturedPayment('],
    ['handleRazorpayWebhook', 'processRazorpayWebhookEvent('],
    ['handleAdminOrderPrintroveSubmit', 'submitOrderToPrintrove('],
    ['handleAdminOrderPrintroveSync', 'syncOrderStatusFromPrintrove('],
    ['handleAdminOrderPrintroveCancel', 'cancelPrintroveOrder('],
    ['handleAdminPrintroveSyncOrders', 'pollShopifyPaidOrdersIntoDb('],
  ]) {
    const start = router.indexOf('async function ' + name + '(');
    assert.ok(start >= 0, name);
    const body = router.slice(start, router.indexOf('\n}', start));
    const gate = body.indexOf('await assertPaymentSchemaReady(');
    assert.ok(gate >= 0 && gate < body.indexOf(operation), name);
    if (['handleVerifyPayment', 'handleRazorpayWebhook'].includes(name)) {
      assert.ok(body.indexOf('await handoffCapturedPayment(') > body.indexOf(operation));
    } else if (name === 'handleCreateOrder') {
      assert.match(body, /resolveAuthoritativeLineItems\(sanitized, \{ req, readOnly: true \}\)/);
    }
  }
  const shopifyWebhookStart = router.indexOf('async function handleShopifyOrderWebhookRoute(');
  assert.ok(shopifyWebhookStart >= 0);
  const shopifyWebhookBody = router.slice(shopifyWebhookStart, router.indexOf('\n}', shopifyWebhookStart));
  assert.doesNotMatch(shopifyWebhookBody, /\bsubmitOrderToPrintrove\s*\(/);

  const printroveWebhookStart = router.indexOf('async function handlePrintroveWebhookRoute(');
  assert.ok(printroveWebhookStart >= 0);

  const supplier = readFileSync(new URL('./printrove.mjs', import.meta.url), 'utf8');
  for (const name of [
    'submitOrderToPrintrove', 'syncOrderStatusFromPrintrove', 'syncAllActivePrintroveOrders',
    'cancelPrintroveOrder', 'handlePrintroveWebhook', 'loadTokenState', 'saveTokenState',
    'logSyncEvent', 'printroveRequest', 'getValidPrintroveToken', 'refreshPrintroveToken',
    'loginPrintroveWithCredentials',
  ]) {
    const start = supplier.indexOf('async function ' + name + '(');
    assert.ok(start >= 0, name);
    const bodyStart = supplier.indexOf(') {', start);
    assert.ok(bodyStart >= 0, name);
    const body = supplier.slice(bodyStart, supplier.indexOf('\n}', bodyStart));
    assert.doesNotMatch(body, /ensureSchema|syncPrintroveCatalogToDb/, name);
    if (name === 'submitOrderToPrintrove') assert.match(body, /resolvePrintroveLineItem\(item, \{ readOnly: true \}\)/);
    if (['syncOrderStatusFromPrintrove', 'syncAllActivePrintroveOrders', 'cancelPrintroveOrder', 'handlePrintroveWebhook'].includes(name)) {
      assert.match(body, /assertSchemaReadyImpl\([^,]+,\s*\{\s*handoff:\s*true\s*\}/, name);
    }
  }
});

test('non-payment route tables remain explicitly provisionable outside dispatch', () => {
  const initializer = readFileSync(new URL('./db.mjs', import.meta.url), 'utf8');
  for (const table of ['users', 'sessions', 'orders', 'rate_limits', 'password_reset_otps', 'backups',
    'integration_tokens', 'printrove_products', 'printrove_settings', 'printrove_designs',
    'printrove_sync_logs', 'webhook_events']) {
    assert.ok(initializer.includes('CREATE TABLE IF NOT EXISTS ' + table + ' ('), table);
  }
});
