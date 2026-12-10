import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmCapturedPayment } from './paymentFlow.mjs';
import { resolveShopifyCheckoutLine } from './shopify.mjs';

const paymentInput = { orderId: 'order_test_1', paymentId: 'pay_test_1', signature: 'valid' };
const pendingOrder = { id: 'TRV-test', total_inr: 2499, currency: 'INR', status: 'pending', razorpay_payment_id: null };
const capturedPayment = { id: 'pay_test_1', order_id: 'order_test_1', status: 'captured', amount: 249900, currency: 'INR' };

function deps(overrides = {}) {
  let currentOrder = { ...pendingOrder };
  let writes = 0;
  return {
    get writes() { return writes; },
    get currentOrder() { return currentOrder; },
    verifySignature: ({ signature }) => signature === 'valid',
    fetchPayment: async () => ({ ...capturedPayment }),
    getOrder: async () => ({ ...currentOrder }),
    markPaidOnce: async (_orderId, paymentId) => {
      writes += 1;
      if (currentOrder.status !== 'pending') return null;
      currentOrder = { ...currentOrder, status: 'paid', razorpay_payment_id: paymentId };
      return { ...currentOrder };
    },
    ...overrides,
  };
}

test('captured payment is matched and persisted exactly once', async () => {
  const d = deps();
  const result = await confirmCapturedPayment({ ...paymentInput, ...d });
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, false);
  assert.equal(result.order.status, 'paid');
  assert.equal(d.writes, 1);
});

test('invalid signature is rejected before querying Razorpay or storage', async () => {
  const d = deps({ verifySignature: () => false, fetchPayment: async () => assert.fail('must not fetch') });
  const result = await confirmCapturedPayment({ ...paymentInput, ...d });
  assert.equal(result.ok, false);
  assert.equal(result.status, 422);
  assert.equal(d.writes, 0);
});

test('failed and uncaptured payments are not marked paid', async () => {
  for (const status of ['failed', 'authorized']) {
    const d = deps({ fetchPayment: async () => ({ ...capturedPayment, status }) });
    const result = await confirmCapturedPayment({ ...paymentInput, ...d });
    assert.equal(result.ok, false);
    assert.equal(d.writes, 0);
  }
});

test('incorrect amount or currency is rejected', async () => {
  for (const payment of [{ amount: 1 }, { currency: 'USD' }]) {
    const d = deps({ fetchPayment: async () => ({ ...capturedPayment, ...payment }) });
    const result = await confirmCapturedPayment({ ...paymentInput, ...d });
    assert.equal(result.ok, false);
    assert.equal(result.status, 422);
    assert.equal(d.writes, 0);
  }
});

test('repeated confirmation for the same captured payment is idempotent', async () => {
  const d = deps();
  await confirmCapturedPayment({ ...paymentInput, ...d });
  const result = await confirmCapturedPayment({ ...paymentInput, ...d });
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, true);
  assert.equal(d.writes, 1);
});

test('database failure is propagated and never reported as checkout success', async () => {
  const d = deps({ markPaidOnce: async () => { throw new Error('simulated isolated repository failure'); } });
  await assert.rejects(() => confirmCapturedPayment({ ...paymentInput, ...d }), /simulated isolated repository failure/);
});

test('Shopify checkout ignores frontend price and resolves authoritative variant data', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'test-token-only';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { node: {
    id: 'gid://shopify/ProductVariant/22', title: 'M / Walnut', sku: 'SKU22',
    price: { amount: '2499', currencyCode: 'INR' }, availableForSale: true,
    quantityAvailable: 3, selectedOptions: [{ name: 'Size', value: 'M' }, { name: 'Color', value: 'Walnut' }],
    product: { id: 'gid://shopify/Product/11', title: 'Trevori Tee' },
  } } }), { status: 200 });
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });
  const resolved = await resolveShopifyCheckoutLine({
    productId: 'gid://shopify/Product/11', selectedVariantId: 'gid://shopify/ProductVariant/22',
    quantity: 2, unitPriceINR: 1, name: 'forged name',
  });
  assert.equal(resolved.unitPriceINR, 2499);
  assert.equal(resolved.name, 'Trevori Tee');
  assert.equal(resolved.size, 'M');
  assert.equal(resolved.color, 'Walnut');
});

test('Shopify checkout rejects a variant belonging to another product', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'test-token-only';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { node: {
    id: 'gid://shopify/ProductVariant/22', product: { id: 'gid://shopify/Product/other' },
  } } }), { status: 200 });
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });
  await assert.rejects(() => resolveShopifyCheckoutLine({
    productId: 'gid://shopify/Product/11', selectedVariantId: 'gid://shopify/ProductVariant/22', quantity: 1,
  }), /could not be verified/);
});
