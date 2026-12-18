import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  cancelPrintroveOrder,
  handlePrintroveWebhook,
  hasAuthoritativeCapturedPayment,
  submitOrderToPrintrove,
  syncAllActivePrintroveOrders,
  syncOrderStatusFromPrintrove,
} from './printrove.mjs';
import {
  ingestShopifyOrderWebhook,
  parseShopifyOrderForPrintrove,
  pollShopifyPaidOrdersIntoDb,
} from './shopify.mjs';
import { PaymentSchemaNotReadyError } from './paymentSchema.mjs';

const capturedOrder = {
  id: 'TRV-test-1',
  status: 'paid',
  total_inr: 1299,
  total_paise: 129900,
  payment_status: 'captured',
  lifecycle_state: 'PAYMENT_VERIFIED',
  refund_status: 'none',
  refunded_paise: 0,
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

test('supplier claim preserves review holds and sends only owned lines once under concurrent retries', async t => {
  withMockPrintroveEnvironment(t);
  const calls = [];
  const options = {
    isDatabaseConfiguredImpl: () => true,
    fetchImpl: async (_url, {body}) => {
      calls.push(JSON.parse(body).order_products);
      throw new Error('simulated lost acknowledgement');
    },
  };
  for (const status of ['manual_review', 'submitting', 'submitted', 'reconciliation_required']) {
    const db = createMockOrderQuery({...capturedOrder, printrove_submission_status:status});
    const result = await submitOrderToPrintrove(capturedOrder.id, {...options, forceRetry:true, queryImpl:db.queryImpl});
    assert.equal(result.skipped, true);
    assert.equal(db.calls.length, 1);
  }
  const db = createMockOrderQuery({...capturedOrder, printrove_submission_status:'pending',
    items:[...capturedOrder.items, {...capturedOrder.items[0], source:'shopify', templateVariantId:333}]});
  const run = () => submitOrderToPrintrove(capturedOrder.id, {...options, queryImpl:db.queryImpl});
  await Promise.all([run(),run()]);
  await submitOrderToPrintrove(capturedOrder.id, {...options, forceRetry:true, queryImpl:db.queryImpl});
  assert.deepEqual(calls, [[{template_variant_id:22, quantity:1}]]);
  assert.equal(db.current.printrove_submission_status, 'submitting');
  const claim = db.calls.find(call => call.sql.includes("SET printrove_submission_status = 'submitting'"));
  for (const predicate of ["payment_status = 'captured'", "lifecycle_state = 'PAYMENT_VERIFIED'",
    "refund_status = 'none'", 'refunded_paise = 0', 'items = $6::jsonb', 'total_paise = total_inr::bigint * 100']) {
    assert.ok(claim.sql.includes(predicate), predicate);
  }
});

test('ambiguous provider replies keep the claim through an explicit retry', async t => {
  withMockPrintroveEnvironment(t);
  for (const status of [200, 408, 409, 503]) {
    const db = createMockOrderQuery({...capturedOrder, printrove_submission_status:'pending'});
    let attempts = 0;
    const options = {
      isDatabaseConfiguredImpl: () => true, queryImpl: db.queryImpl,
      fetchImpl: async () => { attempts++; return new Response('{}', {status}); },
    };
    const result = await submitOrderToPrintrove(capturedOrder.id, options);
    assert.equal(result.reconciliationRequired, true);
    await submitOrderToPrintrove(capturedOrder.id, {...options, forceRetry:true});
    assert.equal(db.current.printrove_submission_status, 'submitting');
    assert.equal(attempts, 1);
  }
});

test('Preview blocks submission before any database or provider operation', async t => {
  const before = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'preview';
  t.after(() => {
    if (before === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = before;
  });
  const forbidden = () => assert.fail('Preview must not reach the adapter');
  const result = await submitOrderToPrintrove(capturedOrder.id, {
    forceRetry:true, isDatabaseConfiguredImpl:forbidden, queryImpl:forbidden, fetchImpl:forbidden,
  });
  assert.equal(result.skipped, true);
  assert.equal(result.submitted, false);
});

test('ingestShopifyOrderWebhook persists atomically, holds imported orders for manual_review without fabricating capture fields, and rolls back on failure', async (t) => {
  const prevSecret = process.env.SHOPIFY_WEBHOOK_SECRET;
  const prevEnv = process.env.VERCEL_ENV;
  delete process.env.VERCEL_ENV;
  process.env.SHOPIFY_WEBHOOK_SECRET = 'synthetic-shopify-webhook-secret';
  t.after(() => {
    if (prevSecret === undefined) delete process.env.SHOPIFY_WEBHOOK_SECRET;
    else process.env.SHOPIFY_WEBHOOK_SECRET = prevSecret;
    if (prevEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevEnv;
  });

  const shopifyOrder = {
    id: 987654,
    name: '#SHP-987654',
    email: 'buyer@example.invalid',
    financial_status: 'paid',
    total_price: '1299.00',
    currency: 'INR',
    shipping_address: {
      first_name: 'Asha', last_name: 'Rao', address1: '101 Residency Rd',
      city: 'Bengaluru', province: 'Karnataka', zip: '560001', country: 'India', phone: '9876543210',
    },
    line_items: [{ id: 1, product_id: 222, variant_id: 333, sku: 'SKU-22', title: 'Printrove Tee', quantity: 1, price: '1299.00' }],
  };
  const rawBody = JSON.stringify(shopifyOrder);
  const hmacHeader = crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET).update(rawBody).digest('base64');

  const state = {
    events: new Map(),
    orders: new Map(),
    commits: 0,
    rollbacks: 0,
    failOrderInsert: false,
    schemaChecks: [],
  };
  const pool = {
    async connect() {
      let snapshot = null;
      return {
        async query(sql, params = []) {
          const stmt = sql.trim();
          if (stmt === 'BEGIN') {
            snapshot = { events: new Map(state.events), orders: new Map(state.orders) };
            return { rows: [] };
          }
          if (stmt.startsWith('INSERT INTO webhook_events')) {
            if (state.events.has(params[0])) return { rows: [] };
            state.events.set(params[0], params);
            return { rows: [{ id: params[0] }] };
          }
          if (stmt.includes('FROM printrove_products')) {
            return { rows: [{
              id: 'printrove-22', printrove_product_id: 22, name: 'Printrove Tee', price_inr: 1299,
              mockup: {}, variants: [{ templateVariantId: 22, sku: 'SKU-22', color: 'Black', size: 'M' }],
              shopify_product_id: 'gid://shopify/Product/222', shopify_variant_map: {},
            }] };
          }
          if (stmt.startsWith('SELECT id FROM orders')) {
            const found = [...state.orders.values()].find((o) => o.id === params[0] || o.shopify_order_id === params[1]);
            return { rows: found ? [{ id: found.id }] : [] };
          }
          if (stmt.startsWith('INSERT INTO orders')) {
            if (state.failOrderInsert) throw new Error('synthetic order insert failure');
            const [id, , , , , , itemsJson, , , status, submissionStatus, shopifyOrderId, shopifyOrderName] = params;
            state.orders.set(id, {
              id, status, printrove_submission_status: submissionStatus,
              shopify_order_id: shopifyOrderId, shopify_order_name: shopifyOrderName, items: JSON.parse(itemsJson),
            });
            return { rows: [{ id }] };
          }
          if (stmt === 'COMMIT') { snapshot = null; state.commits += 1; return { rows: [] }; }
          if (stmt === 'ROLLBACK') {
            if (snapshot) { state.events = snapshot.events; state.orders = snapshot.orders; }
            snapshot = null; state.rollbacks += 1; return { rows: [] };
          }
          throw new Error(`Unexpected SQL: ${stmt}`);
        },
        release() {},
      };
    },
  };

  // Failure inserting order must roll back webhook_events so Shopify retry succeeds cleanly.
  state.failOrderInsert = true;
  await assert.rejects(() => ingestShopifyOrderWebhook({
    rawBody, hmacHeader, webhookId: 'wh-shp-1',
    poolImpl: pool,
    isDatabaseConfiguredImpl: () => true,
    assertSchemaReadyImpl: async (_p, opts) => { state.schemaChecks.push(opts); },
  }), /synthetic order insert failure/);
  assert.equal(state.events.size, 0);
  assert.equal(state.orders.size, 0);
  assert.equal(state.rollbacks, 1);

  // Retry succeeds atomically and keeps order held in pending/manual_review with no auto dispatch.
  state.failOrderInsert = false;
  const ok = await ingestShopifyOrderWebhook({
    rawBody, hmacHeader, webhookId: 'wh-shp-1',
    poolImpl: pool,
    isDatabaseConfiguredImpl: () => true,
    assertSchemaReadyImpl: async (_p, opts) => { state.schemaChecks.push(opts); },
  });
  assert.equal(ok.accepted, true);
  assert.equal(ok.duplicate, false);
  assert.equal(ok.shouldSubmitToPrintrove, false);
  assert.equal(ok.manualReviewRequired, true);
  const persisted = state.orders.get('ord_shp_987654');
  assert.ok(persisted);
  assert.equal(persisted.status, 'pending');
  assert.equal(persisted.printrove_submission_status, 'manual_review');
  assert.deepEqual(state.schemaChecks, [{ catalog: true }, { catalog: true }]);

  // Duplicate delivery does not create a second order or permit dispatch.
  const dup = await ingestShopifyOrderWebhook({
    rawBody, hmacHeader, webhookId: 'wh-shp-1',
    poolImpl: pool,
    isDatabaseConfiguredImpl: () => true,
    assertSchemaReadyImpl: async () => {},
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.shouldSubmitToPrintrove, false);
  assert.equal(state.orders.size, 1);
});

test('pollShopifyPaidOrdersIntoDb checks schema readiness, never auto-submits, and holds imported orders for manual_review', async () => {
  const inserted = [];
  const schemaCalls = [];
  const pool = {
    async query(sql, params = []) {
      if (sql.includes('FROM printrove_products')) {
        return { rows: [{
          id: 'printrove-77', printrove_product_id: 77, name: 'Editorial Hoodie', price_inr: 1999,
          mockup: {}, variants: [{ templateVariantId: 77, sku: 'HOOD-77', color: 'Black', size: 'L' }],
          shopify_product_id: 'gid://shopify/Product/777', shopify_variant_map: {},
        }] };
      }
      if (sql.startsWith('SELECT id FROM orders')) return { rows: [] };
      if (sql.startsWith('INSERT INTO orders')) {
        inserted.push({ sql, params });
        return { rows: [{ id: params[0] }] };
      }
      throw new Error(`Unexpected SQL in poll test: ${sql}`);
    },
  };

  const res = await pollShopifyPaidOrdersIntoDb(10, {
    poolImpl: pool,
    isShopifyAdminConfiguredImpl: () => true,
    isDatabaseConfiguredImpl: () => true,
    assertSchemaReadyImpl: async (_p, opts) => { schemaCalls.push(opts); },
    shopifyAdminGraphqlImpl: async () => ({
      orders: {
        nodes: [{
          id: 'gid://shopify/Order/555111',
          name: '#SHP-555111',
          displayFinancialStatus: 'PAID',
          totalPriceSet: { shopMoney: { amount: '1999.00', currencyCode: 'INR' } },
          shippingAddress: { firstName: 'Dev', lastName: 'User', address1: 'Street 1', city: 'Pune', province: 'MH', zip: '411001', country: 'India', phone: '9876543210' },
          lineItems: { nodes: [{ id: 'li-1', title: 'Editorial Hoodie', sku: 'HOOD-77', quantity: 1, product: { id: 'gid://shopify/Product/777' }, originalUnitPriceSet: { shopMoney: { amount: '1999.00' } } }] },
        }],
      },
    }),
  });

  assert.deepEqual(schemaCalls, [{ catalog: true }]);
  assert.deepEqual(res, { polled: 1, ingested: 1, heldForReview: 1, orderIdsToSubmit: [] });
  assert.equal(inserted.length, 1);
  assert.doesNotMatch(inserted[0].sql, /\btotal_paise\b|\bpayment_status\b|\blifecycle_state\b|\bpaid_at\b/);
  assert.equal(inserted[0].params[9], 'pending');
  assert.equal(inserted[0].params[10], 'manual_review');
});

test('Printrove sync, bulk sync, cancel, and webhook check schema readiness before database operations and never swallow readiness failures', async (t) => {
  const prevSecret = process.env.PRINTROVE_WEBHOOK_SECRET;
  const prevToken = process.env.PRINTROVE_API_TOKEN;
  process.env.PRINTROVE_WEBHOOK_SECRET = 'synthetic-printrove-webhook-secret';
  process.env.PRINTROVE_API_TOKEN = 'synthetic-token-for-mocked-fetch';
  t.after(() => {
    if (prevSecret === undefined) delete process.env.PRINTROVE_WEBHOOK_SECRET;
    else process.env.PRINTROVE_WEBHOOK_SECRET = prevSecret;
    if (prevToken === undefined) delete process.env.PRINTROVE_API_TOKEN;
    else process.env.PRINTROVE_API_TOKEN = prevToken;
  });

  const failSchema = async (_pool, opts) => {
    assert.deepEqual(opts, { handoff: true });
    throw new PaymentSchemaNotReadyError();
  };
  const forbiddenQuery = async () => assert.fail('database query must not execute before schema readiness passes');
  const forbiddenFetch = async () => assert.fail('network request must not execute before schema readiness passes');

  await assert.rejects(() => syncOrderStatusFromPrintrove('TRV-1', {
    poolImpl: {}, queryImpl: forbiddenQuery, fetchImpl: forbiddenFetch,
    isDatabaseConfiguredImpl: () => true, isPrintroveConfiguredImpl: () => true, assertSchemaReadyImpl: failSchema,
  }), PaymentSchemaNotReadyError);

  await assert.rejects(() => syncAllActivePrintroveOrders({
    poolImpl: {}, queryImpl: forbiddenQuery, fetchImpl: forbiddenFetch,
    isDatabaseConfiguredImpl: () => true, isPrintroveConfiguredImpl: () => true, assertSchemaReadyImpl: failSchema,
  }), PaymentSchemaNotReadyError);

  await assert.rejects(() => cancelPrintroveOrder('TRV-1', 'reason', {
    poolImpl: {}, queryImpl: forbiddenQuery, fetchImpl: forbiddenFetch,
    isDatabaseConfiguredImpl: () => true, isPrintroveConfiguredImpl: () => true, assertSchemaReadyImpl: failSchema,
  }), PaymentSchemaNotReadyError);

  const whBody = JSON.stringify({ event_id: 'evt_pr_1', event: 'order.updated', data: { order_id: 9001, status: 'shipped' } });
  const whSig = crypto.createHmac('sha256', process.env.PRINTROVE_WEBHOOK_SECRET).update(whBody).digest('hex');

  await assert.rejects(() => handlePrintroveWebhook({
    rawBody: whBody, signature: whSig, poolImpl: {}, queryImpl: forbiddenQuery, fetchImpl: forbiddenFetch,
    isDatabaseConfiguredImpl: () => true, assertSchemaReadyImpl: failSchema,
  }), PaymentSchemaNotReadyError);

  // Valid Printrove webhook with fallback protects terminal/refunded orders and deduplicates cleanly
  const updates = [];
  const seen = new Set();
  const webhookDeps = {
    rawBody: whBody,
    signature: whSig,
    poolImpl: {},
    isDatabaseConfiguredImpl: () => true,
    assertSchemaReadyImpl: async (_pool, opts) => assert.deepEqual(opts, { handoff: true }),
    syncOrderStatusImpl: async () => { throw new Error('simulated Printrove GET timeout'); },
    logSyncEventImpl: async () => {},
    queryImpl: async (sql, params = []) => {
      if (sql.startsWith('INSERT INTO webhook_events')) {
        if (seen.has(params[0])) return { rows: [] };
        seen.add(params[0]);
        return { rows: [{ id: params[0] }] };
      }
      if (sql.startsWith('SELECT id FROM orders')) return { rows: [{ id: 'TRV-9001' }] };
      if (sql.startsWith('UPDATE orders')) { updates.push(sql); return { rows: [] }; }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  const first = await handlePrintroveWebhook(webhookDeps);
  const second = await handlePrintroveWebhook(webhookDeps);
  assert.equal(first.accepted, true);
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(updates.length, 1);
  assert.match(updates[0], /WHEN status IN \('cancelled', 'failed', 'refunded', 'refund_pending', 'partially_refunded'\) THEN status/);
});
