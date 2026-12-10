import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmCapturedPayment } from './paymentFlow.mjs';
import { fetchLiveShopifyCatalog, getShopifyConfig, resolveShopifyCheckoutLine } from './shopify.mjs';
import { handleApiRequest } from './apiRouter.mjs';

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

test('getShopifyConfig fails closed with missing env var names and zero leaked secrets', (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  delete process.env.SHOPIFY_STORE_DOMAIN;
  delete process.env.SHOPIFY_STOREFRONT_TOKEN;
  t.after(() => {
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });

  assert.throws(
    () => getShopifyConfig(),
    (err) =>
      err?.status === 503 &&
      err?.code === 'SHOPIFY_NOT_CONFIGURED' &&
      Array.isArray(err?.missing) &&
      err.missing.includes('SHOPIFY_STORE_DOMAIN') &&
      err.missing.includes('SHOPIFY_STOREFRONT_TOKEN')
  );
});

test('fetchLiveShopifyCatalog never caches temporary failures and recovers when Shopify returns 200', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-recovery-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'secret-storefront-token-123';
  const originalFetch = globalThis.fetch;

  let callCount = 0;
  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Response(
        JSON.stringify({ errors: [{ message: 'Unavailable Shop', extensions: { code: 'PAYMENT_REQUIRED' } }] }),
        { status: 402, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        data: {
          products: {
            edges: [
              {
                node: {
                  id: 'gid://shopify/Product/99',
                  handle: 'atelier-hoodie',
                  title: 'Atelier Heavy Hoodie',
                  description: 'French terry hoodie',
                  productType: 'Hoodies',
                  tags: ['Men'],
                  availableForSale: true,
                  totalInventory: 5,
                  onlineStoreUrl: 'https://trevori.vercel.app/products/atelier-hoodie',
                  variants: {
                    edges: [
                      {
                        node: {
                          id: 'gid://shopify/ProductVariant/991',
                          title: 'Black / M',
                          sku: 'ATELIER-BLK-M',
                          price: { amount: '2499', currencyCode: 'INR' },
                          availableForSale: true,
                          quantityAvailable: 5,
                          image: null,
                          selectedOptions: [
                            { name: 'Color', value: 'Black' },
                            { name: 'Size', value: 'M' },
                          ],
                        },
                      },
                    ],
                  },
                  images: { edges: [] },
                },
              },
            ],
          },
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });

  const failed = await fetchLiveShopifyCatalog(false);
  assert.equal(failed.configured, true);
  assert.equal(failed.status, 402);
  assert.equal(failed.code, 'SHOPIFY_SHOP_UNAVAILABLE');
  assert.deepEqual(failed.products, []);
  assert.equal(failed.error.includes('secret-storefront-token-123'), false);

  const recovered = await fetchLiveShopifyCatalog(false);
  assert.equal(recovered.configured, true);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.error, null);
  assert.equal(recovered.products.length, 1);
  assert.equal(recovered.products[0].name, 'Atelier Heavy Hoodie');
});

test('POST /api/shopify/graphql reports 503 when unconfigured, 402 when store unavailable, and 200 on success without leaking token', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  const originalFetch = globalThis.fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });

  const invokeGraphql = async () => {
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const req = {
      method: 'POST',
      url: '/api/shopify/graphql',
      headers: {},
      body: { query: '{ shop { name } }' },
    };
    const res = {
      setHeader(name, value) { headers[String(name).toLowerCase()] = value; },
      getHeader(name) { return headers[String(name).toLowerCase()]; },
      get statusCode() { return statusCode; },
      set statusCode(code) { statusCode = code; },
      end(chunk) { rawBody = String(chunk || ''); },
    };
    await handleApiRequest(req, res);
    return { status: statusCode, json: JSON.parse(rawBody), rawBody };
  };

  delete process.env.SHOPIFY_STORE_DOMAIN;
  delete process.env.SHOPIFY_STOREFRONT_TOKEN;
  const unconfigured = await invokeGraphql();
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.json.code, 'SHOPIFY_NOT_CONFIGURED');
  assert.deepEqual(unconfigured.json.missing, ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_TOKEN']);

  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-proxy-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'super-secret-token-xyz';
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ errors: [{ message: 'Unavailable Shop', extensions: { code: 'PAYMENT_REQUIRED' } }] }),
      { status: 402, headers: { 'content-type': 'application/json' } }
    );
  const unavailable = await invokeGraphql();
  assert.equal(unavailable.status, 402);
  assert.equal(unavailable.json.code, 'SHOPIFY_SHOP_UNAVAILABLE');
  assert.equal(unavailable.rawBody.includes('super-secret-token-xyz'), false);

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: { shop: { name: 'TREVORI' } } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const ok = await invokeGraphql();
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.shop.name, 'TREVORI');
});
