import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasAuthoritativeCapturedPayment,
  submitOrderToPrintrove,
} from './printrove.mjs';
import { parseShopifyOrderForPrintrove } from './shopify.mjs';

const capturedOrder = {
  id: 'TRV-test-1',
  status: 'paid',
  total_inr: 1299,
  currency: 'INR',
  paid_at: new Date('2026-12-15T00:00:00.000Z'),
  razorpay_order_id: 'order_test_1',
  razorpay_payment_id: 'pay_test_1',
  printrove_submission_status: 'failed',
  printrove_retry_count: 1,
  items: [{
    source: 'printrove',
    productId: 'printrove-22',
    templateVariantId: 22,
    name: 'Synthetic test tee',
    size: 'M',
    color: 'Black',
    quantity: 1,
    unitPriceINR: 1299,
  }],
  customer_name: 'Synthetic Customer',
  customer_phone: '9876543210',
  customer_email: 'test@example.invalid',
  shipping_details: {
    name: 'Synthetic Customer',
    phone: '9876543210',
    address1: '123 Test Road',
    city: 'Mumbai',
    state: 'Maharashtra',
    pincode: '400001',
    country: 'India',
  },
};

function withMockPrintroveEnvironment(t) {
  const keys = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL', 'PRINTROVE_API_TOKEN', 'PRINTROVE_API_URL'];
  const prior = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  process.env.PRINTROVE_API_TOKEN = 'synthetic-token-for-mocked-fetch';
  process.env.PRINTROVE_API_URL = 'https://printrove.invalid/api';
  t.after(() => {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function createMockOrderQuery(initialOrder, { beforeClaim } = {}) {
  let current = { ...initialOrder };
  const calls = [];

  const queryImpl = async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.startsWith('SELECT * FROM orders')) return { rows: [{ ...current }] };

    if (sql.includes("SET printrove_submission_status = 'submitting'")) {
      beforeClaim?.(current);
      if (
        !hasAuthoritativeCapturedPayment(current) ||
        current.printrove_order_id ||
        !(params[2] || []).includes(current.printrove_submission_status)
      ) {
        return { rows: [] };
      }
      current = {
        ...current,
        printrove_submission_status: 'submitting',
        printrove_idempotency_key: current.printrove_idempotency_key || params[1],
        printrove_reference_number: current.printrove_reference_number || current.id,
      };
      return { rows: [{ ...current }] };
    }

    throw new Error(`Unexpected SQL in Printrove safety test: ${sql}`);
  };

  return { queryImpl, calls, get current() { return current; } };
}

test('Printrove dispatch rejects unpaid, cancelled, refunded, failed, ambiguous, and unknown states', async (t) => {
  withMockPrintroveEnvironment(t);
  const blockedOrders = [
    { ...capturedOrder, status: 'pending' },
    { ...capturedOrder, status: 'cancelled' },
    { ...capturedOrder, status: 'refunded' },
    { ...capturedOrder, status: 'partially_refunded' },
    { ...capturedOrder, status: 'failed' },
    { ...capturedOrder, status: 'processing' },
    { ...capturedOrder, status: 'authorized' },
    { ...capturedOrder, status: 'unrecognized' },
    { ...capturedOrder, razorpay_payment_id: null },
    { ...capturedOrder, paid_at: null },
    { ...capturedOrder, paid_at: 'invalid' },
    { ...capturedOrder, paid_at: '2999-01-01T00:00:00Z' },
    { ...capturedOrder, razorpay_order_id: '' },
    { ...capturedOrder, currency: 'USD' },
    { ...capturedOrder, total_inr: 0 },
  ];

  for (const order of blockedOrders) {
    const db = createMockOrderQuery(order);
    let adapterCalls = 0;
    assert.equal(hasAuthoritativeCapturedPayment(order), false);
    const result = await submitOrderToPrintrove(order.id, {
      forceRetry: true,
      isDatabaseConfiguredImpl: () => true,
      ensureSchemaImpl: async () => {},
      queryImpl: db.queryImpl,
      fetchImpl: async () => { adapterCalls += 1; throw new Error('adapter must not be called'); },
    });
    assert.equal(result.skipped, true, `status ${order.status}`);
    assert.equal(adapterCalls, 0, `status ${order.status}`);
    assert.equal(db.calls.some((call) => call.sql.includes("SET printrove_submission_status = 'submitting'")), false);
  }
});

test('Printrove preflight database errors fail closed before any adapter call', async (t) => {
  withMockPrintroveEnvironment(t);
  let adapterCalls = 0;
  await assert.rejects(
    () => submitOrderToPrintrove(capturedOrder.id, {
      forceRetry: true,
      isDatabaseConfiguredImpl: () => true,
      ensureSchemaImpl: async () => {},
      queryImpl: async () => { throw new Error('synthetic database read failure'); },
      fetchImpl: async () => { adapterCalls += 1; throw new Error('adapter must not be called'); },
    }),
    /synthetic database read failure/
  );
  assert.equal(adapterCalls, 0);
});

test('Shopify payment flags alone cannot authorize Printrove dispatch', () => {
  const parse = (financial_status) => parseShopifyOrderForPrintrove({
    id: '12345',
    financial_status,
    line_items: [],
    total_price: '1299.00',
    currency: 'INR',
  });

  for (const status of ['paid', 'authorized', 'partially_paid', 'partially_refunded', 'refunded', 'pending']) {
    const parsed = parse(status);
    assert.ok(parsed, status);
    assert.equal(hasAuthoritativeCapturedPayment({
      status: parsed.isPaid ? 'paid' : 'pending',
      paid_at: parsed.isPaid ? new Date() : null,
      total_inr: 1299,
      currency: 'INR',
      shopify_order_id: parsed.shopifyOrderId,
    }), false, status);
  }
});

test('atomic Printrove claim blocks a refund that arrives after preflight and before claim', async (t) => {
  withMockPrintroveEnvironment(t);
  const order = { ...capturedOrder };
  const db = createMockOrderQuery(order, {
    beforeClaim(current) { current.status = 'refunded'; },
  });
  let adapterCalls = 0;
  const result = await submitOrderToPrintrove(order.id, {
    forceRetry: true,
    isDatabaseConfiguredImpl: () => true,
    ensureSchemaImpl: async () => {},
    queryImpl: db.queryImpl,
    fetchImpl: async () => { adapterCalls += 1; throw new Error('adapter must not be called'); },
  });

  const claim = db.calls.find((call) => call.sql.includes("SET printrove_submission_status = 'submitting'"));
  assert.ok(claim);
  assert.match(claim.sql, /status = 'paid'/);
  assert.match(claim.sql, /paid_at IS NOT NULL/);
  assert.match(claim.sql, /razorpay_order_id/);
  assert.match(claim.sql, /razorpay_payment_id/);
  assert.doesNotMatch(claim.sql, /OR.*shopify_order_id/);
  assert.match(claim.sql, /UPPER\(BTRIM\(currency\)\) = 'INR'/);
  assert.match(claim.sql, /NOT EXISTS[\s\S]*refund\.%/);
  assert.doesNotMatch(claim.sql, /'submitting'\]/);
  assert.equal(result.submitted, false);
  assert.equal(adapterCalls, 0);
});

test('uncertain supplier submission keeps the claim and does not retry the POST', async (t) => {
  withMockPrintroveEnvironment(t);
  const db = createMockOrderQuery(capturedOrder);
  let posts = 0;
  const result = await submitOrderToPrintrove(capturedOrder.id, {
    forceRetry: true,
    isDatabaseConfiguredImpl: () => true,
    ensureSchemaImpl: async () => {},
    queryImpl: db.queryImpl,
    fetchImpl: async (_url, options) => {
      if (options.method === 'POST') posts += 1;
      throw new Error('simulated timeout after submission');
    },
  });
  assert.equal(result.reconciliationRequired, true);
  assert.equal(posts, 1);
  assert.equal(db.current.printrove_submission_status, 'submitting');
});

test('valid paid order passes the same atomic claim and reaches only the mocked Printrove adapter', async (t) => {
  withMockPrintroveEnvironment(t);
  const db = createMockOrderQuery({ ...capturedOrder });
  const requests = [];
  const result = await submitOrderToPrintrove(capturedOrder.id, {
    forceRetry: true,
    isDatabaseConfiguredImpl: () => true,
    ensureSchemaImpl: async () => {},
    queryImpl: db.queryImpl,
    applyOrderPayloadImpl: async (_orderId, providerOrder, _status, queryImpl) => {
      assert.equal(queryImpl, db.queryImpl);
      return { ...db.current, printrove_order_id: providerOrder.id, printrove_submission_status: 'submitted' };
    },
    logSyncEventImpl: async () => {},
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return new Response(JSON.stringify({ order: { id: 9001, orderNumber: 'TEST-9001', status: 'received' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal(hasAuthoritativeCapturedPayment(capturedOrder), true);
  assert.equal(result.submitted, true);
  assert.equal(result.printroveOrderId, 9001);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://printrove.invalid/api/external/orders');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['Idempotency-Key'], `trevori-${capturedOrder.id}`);
});
