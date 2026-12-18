import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { confirmCapturedPayment, shouldAutoSubmitSupplier } from './paymentFlow.mjs';
import vercelApiHandler from '../api/index.mjs';
import {
  fetchLiveShopifyCatalog,
  getShopifyConfig,
  getShopifyAdminConfig,
  isShopifyAdminConfigured,
  verifyShopifyWebhookHmac,
  resolveShopifyCheckoutLine,
} from './shopify.mjs';
import { handleApiRequest } from './apiRouter.mjs';
import { getProductRoutePath } from '../src/services/productCatalog.mjs';

const paymentInput = { orderId: 'order_test_1', paymentId: 'pay_test_1', signature: 'valid' };
const pendingOrder = { id: 'TRV-test', total_inr: 2499, total_paise: 249900, currency: 'INR', status: 'pending', payment_status: 'pending', refund_status: 'none', refunded_paise: 0, lifecycle_state: 'PAYMENT_PENDING', paid_at: null, razorpay_order_id: 'order_test_1', razorpay_payment_id: null };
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
      currentOrder = { ...currentOrder, status: 'paid', payment_status: 'captured', lifecycle_state: 'PAYMENT_VERIFIED', paid_at: new Date(), razorpay_payment_id: paymentId };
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

test('payment or order association mismatches are rejected without marking paid', async () => {
  const d = deps({
    fetchPayment: async () => ({ ...capturedPayment, order_id: 'order_other' }),
  });
  const mismatch = await confirmCapturedPayment({ ...paymentInput, ...d });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 422);
  assert.equal(d.writes, 0);

  const paymentIdMismatch = deps({
    fetchPayment: async () => ({ ...capturedPayment, id: 'pay_other' }),
  });
  const badPayment = await confirmCapturedPayment({ ...paymentInput, ...paymentIdMismatch });
  assert.equal(badPayment.ok, false);
  assert.equal(paymentIdMismatch.writes, 0);
});

test('cancelled, failed, and refunded orders cannot transition to paid', async () => {
  for (const status of ['cancelled', 'failed', 'refunded']) {
    const d = deps({ getOrder: async () => ({ ...pendingOrder, status }) });
    const result = await confirmCapturedPayment({ ...paymentInput, ...d });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.equal(d.writes, 0);
  }
});

test('ambiguous payment lookup is propagated without marking the order paid', async () => {
  const d = deps({ fetchPayment: async () => { throw new Error('simulated payment lookup timeout'); } });
  await assert.rejects(() => confirmCapturedPayment({ ...paymentInput, ...d }), /lookup timeout/);
  assert.equal(d.writes, 0);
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

test('supplier auto-submission is limited to verified paid Production orders', () => {
  assert.equal(shouldAutoSubmitSupplier({ environment: 'preview', orderStatus: 'paid' }), false);
  assert.equal(shouldAutoSubmitSupplier({ environment: 'development', orderStatus: 'paid' }), false);
  assert.equal(shouldAutoSubmitSupplier({ environment: 'production', orderStatus: 'pending' }), false);
  assert.equal(shouldAutoSubmitSupplier({ environment: 'production', orderStatus: 'cancelled' }), false);
  assert.equal(shouldAutoSubmitSupplier({ environment: 'production', orderStatus: 'refunded' }), false);
  assert.equal(shouldAutoSubmitSupplier({ environment: 'production', orderStatus: 'paid' }), true);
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
    product: {
      id: 'gid://shopify/Product/11', title: 'Trevori Tee', handle: 'trevori-tee', availableForSale: true,
      images: { edges: [{ node: { url: 'https://cdn.shopify.com/trevori-tee.jpg' } }] },
    },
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

test('Shopify checkout rejects products without a handle, availability, or required image', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'test-token-only';
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });

  const invalidProducts = [
    { id: 'gid://shopify/Product/11', title: 'Tee', handle: '', availableForSale: true, images: { edges: [{ node: { url: 'https://cdn.shopify.com/tee.jpg' } }] } },
    { id: 'gid://shopify/Product/11', title: 'Tee', handle: 'tee', availableForSale: false, images: { edges: [{ node: { url: 'https://cdn.shopify.com/tee.jpg' } }] } },
    { id: 'gid://shopify/Product/11', title: 'Tee', handle: 'tee', availableForSale: true, images: { edges: [] } },
  ];
  for (const product of invalidProducts) {
    globalThis.fetch = async () => new Response(JSON.stringify({ data: { node: {
      id: 'gid://shopify/ProductVariant/22', title: 'M', sku: 'SKU22',
      price: { amount: '2499', currencyCode: 'INR' }, availableForSale: true,
      selectedOptions: [{ name: 'Size', value: 'M' }], product,
    } } }), { status: 200 });
    await assert.rejects(() => resolveShopifyCheckoutLine({
      productId: 'gid://shopify/Product/11', selectedVariantId: 'gid://shopify/ProductVariant/22', quantity: 1,
    }), /incomplete/);
  }
});

test('Shopify checkout rejects zero-priced and unavailable variants', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'test-token-only';
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
  });

  const baseVariant = {
    id: 'gid://shopify/ProductVariant/22', title: 'M', sku: 'SKU22',
    price: { amount: '1299', currencyCode: 'INR' }, availableForSale: true,
    selectedOptions: [{ name: 'Size', value: 'M' }],
    product: {
      id: 'gid://shopify/Product/11', title: 'Trevori Tee', handle: 'trevori-tee', availableForSale: true,
      images: { edges: [{ node: { url: 'https://cdn.shopify.com/trevori-tee.jpg' } }] },
    },
  };
  for (const variant of [
    { ...baseVariant, price: { amount: '0.00', currencyCode: 'INR' } },
    { ...baseVariant, availableForSale: false },
  ]) {
    globalThis.fetch = async () => new Response(JSON.stringify({ data: { node: variant } }), { status: 200 });
    await assert.rejects(() => resolveShopifyCheckoutLine({
      productId: 'gid://shopify/Product/11', selectedVariantId: 'gid://shopify/ProductVariant/22', quantity: 1,
    }));
  }
});

test('getShopifyConfig fails closed with missing env var names and zero leaked secrets', (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  const previousPrivateToken = process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  const previousVercelEnv = process.env.VERCEL_ENV;
  delete process.env.SHOPIFY_STORE_DOMAIN;
  delete process.env.SHOPIFY_STOREFRONT_TOKEN;
  delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  delete process.env.VERCEL_ENV;
  t.after(() => {
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
    if (previousPrivateToken === undefined) delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = previousPrivateToken;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  });

  assert.throws(
    () => getShopifyConfig(),
    (err) =>
      err?.status === 503 &&
      err?.code === 'SHOPIFY_NOT_CONFIGURED' &&
      Array.isArray(err?.missing) &&
      err.missing.includes('SHOPIFY_STORE_DOMAIN') &&
      err.missing.includes('SHOPIFY_STOREFRONT_PRIVATE_TOKEN') &&
      err.missing.includes('SHOPIFY_STOREFRONT_TOKEN')
  );
});

test('Shopify Storefront credentials are Preview-only and Production never reads Preview values', (t) => {
  const keys = [
    'VERCEL', 'VERCEL_ENV', 'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN',
    'SHOPIFY_STOREFRONT_TOKEN', 'SHOPIFY_API_VERSION', 'PREVIEW_SHOPIFY_STORE_DOMAIN',
    'PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'PREVIEW_SHOPIFY_STOREFRONT_TOKEN',
    'PREVIEW_SHOPIFY_API_VERSION',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.VERCEL_ENV = 'preview';
  process.env.SHOPIFY_STORE_DOMAIN = 'production.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'production-private-placeholder';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'production-public-placeholder';
  process.env.SHOPIFY_API_VERSION = '2026-07';
  delete process.env.PREVIEW_SHOPIFY_STORE_DOMAIN;
  delete process.env.PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  delete process.env.PREVIEW_SHOPIFY_STOREFRONT_TOKEN;
  assert.throws(() => getShopifyConfig(), (error) => {
    assert.equal(error.code, 'SHOPIFY_NOT_CONFIGURED');
    assert.deepEqual(error.missing, [
      'PREVIEW_SHOPIFY_STORE_DOMAIN',
      'PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN',
      'PREVIEW_SHOPIFY_STOREFRONT_TOKEN',
    ]);
    return true;
  });

  process.env.PREVIEW_SHOPIFY_STORE_DOMAIN = 'preview.myshopify.com';
  process.env.PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'preview-private-placeholder';
  process.env.PREVIEW_SHOPIFY_API_VERSION = '2026-10';
  const preview = getShopifyConfig();
  assert.equal(preview.storeDomain, 'preview.myshopify.com');
  assert.equal(preview.storefrontAccessToken, 'preview-private-placeholder');
  assert.equal(preview.storefrontTokenHeader, 'Shopify-Storefront-Private-Token');
  assert.equal(preview.apiVersion, '2026-10');
  delete process.env.PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  process.env.PREVIEW_SHOPIFY_STOREFRONT_TOKEN = 'preview-public-placeholder';
  const previewPublic = getShopifyConfig();
  assert.equal(previewPublic.storefrontAccessToken, 'preview-public-placeholder');
  assert.equal(previewPublic.storefrontTokenHeader, 'X-Shopify-Storefront-Access-Token');

  process.env.VERCEL_ENV = 'production';
  process.env.SHOPIFY_STORE_DOMAIN = 'production.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'production-private-placeholder';
  process.env.SHOPIFY_API_VERSION = '2026-07';
  const production = getShopifyConfig();
  assert.equal(production.storeDomain, 'production.myshopify.com');
  assert.equal(production.storefrontAccessToken, 'production-private-placeholder');
  assert.equal(production.storefrontTokenHeader, 'Shopify-Storefront-Private-Token');
  assert.equal(production.apiVersion, '2026-07');

  delete process.env.SHOPIFY_STORE_DOMAIN;
  delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  delete process.env.SHOPIFY_STOREFRONT_TOKEN;
  assert.throws(() => getShopifyConfig(), (error) => {
    assert.deepEqual(error.missing, [
      'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'SHOPIFY_STOREFRONT_TOKEN',
    ]);
    return true;
  });
});

test('Shopify Admin token and webhook secret are deployment-scoped', (t) => {
  const keys = [
    'VERCEL_ENV', 'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN', 'SHOPIFY_WEBHOOK_SECRET',
    'PREVIEW_SHOPIFY_STORE_DOMAIN', 'PREVIEW_SHOPIFY_ADMIN_TOKEN', 'PREVIEW_SHOPIFY_WEBHOOK_SECRET',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.VERCEL_ENV = 'preview';
  process.env.SHOPIFY_STORE_DOMAIN = 'production.myshopify.com';
  process.env.SHOPIFY_ADMIN_TOKEN = 'production-admin-placeholder';
  process.env.SHOPIFY_WEBHOOK_SECRET = 'production-webhook-placeholder';
  process.env.PREVIEW_SHOPIFY_STORE_DOMAIN = 'preview.myshopify.com';
  delete process.env.PREVIEW_SHOPIFY_ADMIN_TOKEN;
  delete process.env.PREVIEW_SHOPIFY_WEBHOOK_SECRET;
  assert.equal(isShopifyAdminConfigured(), false);
  assert.throws(() => getShopifyAdminConfig(), /PREVIEW_SHOPIFY_ADMIN_TOKEN/);
  assert.equal(verifyShopifyWebhookHmac('body', 'invalid'), false);

  process.env.PREVIEW_SHOPIFY_ADMIN_TOKEN = 'preview-admin-placeholder';
  process.env.PREVIEW_SHOPIFY_WEBHOOK_SECRET = 'preview-webhook-placeholder';
  assert.equal(getShopifyAdminConfig().adminAccessToken, 'preview-admin-placeholder');
  const body = 'preview webhook body';
  const previewSignature = crypto.createHmac('sha256', 'preview-webhook-placeholder').update(body).digest('base64');
  const productionSignature = crypto.createHmac('sha256', 'production-webhook-placeholder').update(body).digest('base64');
  assert.equal(verifyShopifyWebhookHmac(body, previewSignature), true);
  assert.equal(verifyShopifyWebhookHmac(body, productionSignature), false);
  process.env.VERCEL_ENV = 'production';
  assert.equal(verifyShopifyWebhookHmac(body, productionSignature), true);
});

test('Preview Shopify catalog uses the private token and maps real response fields without leaking production credentials', async (t) => {
  const keys = [
    'VERCEL', 'VERCEL_ENV', 'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN',
    'SHOPIFY_STOREFRONT_TOKEN', 'SHOPIFY_API_VERSION', 'PREVIEW_SHOPIFY_STORE_DOMAIN',
    'PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'PREVIEW_SHOPIFY_API_VERSION',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const requests = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.VERCEL = '1';
  process.env.VERCEL_ENV = 'preview';
  process.env.SHOPIFY_STORE_DOMAIN = 'production.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'production-private-placeholder';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'production-public-placeholder';
  process.env.SHOPIFY_API_VERSION = '2026-07';
  process.env.PREVIEW_SHOPIFY_STORE_DOMAIN = 'preview.myshopify.com';
  process.env.PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'preview-private-placeholder';
  process.env.PREVIEW_SHOPIFY_API_VERSION = '2026-10';

  globalThis.fetch = async (url, options) => {
    const request = { url: String(url), headers: options.headers, ...JSON.parse(options.body) };
    requests.push(request);
    if (request.query.includes('query GetProducts')) {
      return new Response(JSON.stringify({ data: { products: {
        pageInfo: { hasNextPage: false, endCursor: null },
        edges: [{ node: {
          id: 'gid://shopify/Product/preview-1', handle: 'preview-tee', title: 'Preview Tee',
          description: 'Cotton tee', productType: 'T-Shirts', tags: ['Women'], availableForSale: true,
          totalInventory: 4,
          variants: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: {
            id: 'gid://shopify/ProductVariant/preview-1', title: 'M', sku: 'TEST-M',
            price: { amount: '1299.00', currencyCode: 'INR' }, availableForSale: true,
            quantityAvailable: 4, selectedOptions: [{ name: 'Size', value: 'M' }],
          } }] },
          collections: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: {
            id: 'gid://shopify/Collection/preview-1', handle: 'essentials', title: 'Essentials',
          } }] },
          images: { edges: [{ node: { url: 'https://cdn.shopify.com/preview-tee.jpg' } }] },
        } }],
      } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: { collections: {
      pageInfo: { hasNextPage: false, endCursor: null },
      edges: [{ node: { id: 'gid://shopify/Collection/preview-1', handle: 'essentials', title: 'Essentials' } }],
    } } }), { status: 200 });
  };

  const catalog = await fetchLiveShopifyCatalog(true, {
    req: { headers: { 'x-vercel-forwarded-for': '8.8.8.8', 'x-forwarded-for': '203.0.113.4' } },
  });
  assert.equal(catalog.configured, true);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.products.length, 1);
  assert.equal(catalog.products[0].handle, 'preview-tee');
  assert.equal(catalog.products[0].priceINR, 1299);
  assert.equal(catalog.products[0].images.primary, 'https://cdn.shopify.com/preview-tee.jpg');
  assert.equal(catalog.products[0].variants[0].size, 'M');
  assert.equal(catalog.products[0].variants[0].available, true);
  assert.equal(catalog.products[0].stockCount, 4);
  assert.deepEqual(catalog.collections.map((item) => item.handle), ['essentials']);
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.url === 'https://preview.myshopify.com/api/2026-10/graphql.json'));
  assert.ok(requests.every((request) => request.headers['Shopify-Storefront-Private-Token'] === 'preview-private-placeholder'));
  assert.ok(requests.every((request) => request.headers['X-Shopify-Storefront-Access-Token'] === undefined));
  assert.ok(requests.every((request) => request.headers['Shopify-Storefront-Buyer-IP'] === '8.8.8.8'));
});

test('Shopify catalog paginates products, variants and collections and rejects non-INR display prices', async (t) => {
  const keys = ['VERCEL', 'VERCEL_ENV', 'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_TOKEN'];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const requests = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-pagination-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'public-test-placeholder';
  const productNode = (id, title, { variantsNext = false, collectionsNext = false } = {}) => ({
    id,
    handle: title.toLowerCase().replaceAll(' ', '-'),
    title,
    productType: 'T-Shirts',
    tags: [],
    availableForSale: true,
    totalInventory: 2,
    images: { edges: [{ node: { url: `https://cdn.shopify.com/${id}.jpg` } }] },
    variants: {
      pageInfo: { hasNextPage: variantsNext, endCursor: variantsNext ? 'variant-cursor-2' : null },
      edges: [{ node: {
        id: `gid://shopify/ProductVariant/${id.split('/').at(-1)}-M`, title: 'M',
        price: { amount: '1200.00', currencyCode: 'INR' }, availableForSale: true,
        quantityAvailable: 2, selectedOptions: [{ name: 'Size', value: 'M' }],
      } }],
    },
    collections: {
      pageInfo: { hasNextPage: collectionsNext, endCursor: collectionsNext ? 'product-collection-cursor' : null },
      edges: [{ node: { id: 'gid://shopify/Collection/1', handle: 'tees', title: 'Tees' } }],
    },
  });
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    if (request.query.includes('query GetProducts')) {
      const firstPage = !request.variables.after;
      const nodes = firstPage
        ? [productNode('gid://shopify/Product/1', 'First Tee', { variantsNext: true, collectionsNext: true })]
        : [productNode('gid://shopify/Product/2', 'Second Tee')];
      return new Response(JSON.stringify({ data: { products: {
        pageInfo: { hasNextPage: firstPage, endCursor: firstPage ? 'product-cursor-2' : null },
        edges: nodes.map((node) => ({ node })),
      } } }), { status: 200 });
    }
    if (request.query.includes('query GetProductVariants')) {
      return new Response(JSON.stringify({ data: { node: { variants: {
        pageInfo: { hasNextPage: false, endCursor: null },
        edges: [{ node: {
          id: 'gid://shopify/ProductVariant/1-L', title: 'L', price: { amount: '15.00', currencyCode: 'USD' },
          availableForSale: true, quantityAvailable: 1, selectedOptions: [{ name: 'Size', value: 'L' }],
        } }],
      } } } }), { status: 200 });
    }
    if (request.query.includes('query GetProductCollections')) {
      return new Response(JSON.stringify({ data: { node: { collections: {
        pageInfo: { hasNextPage: false, endCursor: null },
        edges: [{ node: { id: 'gid://shopify/Collection/2', handle: 'summer', title: 'Summer' } }],
      } } } }), { status: 200 });
    }
    const firstPage = !request.variables.after;
    return new Response(JSON.stringify({ data: { collections: {
      pageInfo: { hasNextPage: firstPage, endCursor: firstPage ? 'collection-cursor-2' : null },
      edges: firstPage
        ? [{ node: { id: 'gid://shopify/Collection/1', handle: 'tees', title: 'Tees' } }]
        : [{ node: { id: 'gid://shopify/Collection/2', handle: 'summer', title: 'Summer' } }],
    } } }), { status: 200 });
  };

  const catalog = await fetchLiveShopifyCatalog(true);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.products.length, 2);
  assert.equal(catalog.products[0].variants.length, 2);
  assert.equal(catalog.products[0].variants[0].priceINR, 1200);
  assert.equal(catalog.products[0].variants[1].priceINR, 0);
  assert.equal(catalog.products[0].priceINR, 1200);
  assert.equal(catalog.products[0].images.primary, 'https://cdn.shopify.com/gid://shopify/Product/1.jpg');
  assert.deepEqual(catalog.products[0].shopifyCollections.map((item) => item.handle), ['tees', 'summer']);
  assert.deepEqual(catalog.collections.map((item) => item.handle), ['tees', 'summer']);
  assert.ok(requests.some((item) => item.query.includes('GetProducts') && item.variables.after === 'product-cursor-2'));
  assert.ok(requests.some((item) => item.query.includes('GetProductVariants') && item.variables.after === 'variant-cursor-2'));
  assert.ok(requests.some((item) => item.query.includes('GetProductCollections') && item.variables.after === 'product-collection-cursor'));
  assert.ok(requests.some((item) => item.query.includes('GetCollections') && item.variables.after === 'collection-cursor-2'));
});

test('/api/products returns the mapped Shopify products, collections and operational metadata', async (t) => {
  const keys = [
    'VERCEL', 'VERCEL_ENV', 'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_TOKEN',
    'SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'PREVIEW_SHOPIFY_STORE_DOMAIN',
    'PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'PREVIEW_SHOPIFY_API_VERSION',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.VERCEL = '1';
  process.env.VERCEL_ENV = 'preview';
  process.env.PREVIEW_SHOPIFY_STORE_DOMAIN = 'api-preview.myshopify.com';
  process.env.PREVIEW_SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'api-preview-token-placeholder';
  process.env.PREVIEW_SHOPIFY_API_VERSION = '2026-10';
  process.env.SHOPIFY_STORE_DOMAIN = 'api-production.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'api-production-token-placeholder';
  delete process.env.SHOPIFY_STOREFRONT_TOKEN;

  globalThis.fetch = async (_url, options) => {
    const { query } = JSON.parse(options.body);
    if (query.includes('query GetProducts')) {
      return new Response(JSON.stringify({ data: { products: {
        pageInfo: { hasNextPage: false, endCursor: null },
        edges: [{ node: {
          id: 'gid://shopify/Product/api-1', handle: 'api-shirt', title: 'API Shirt',
          productType: 'T-Shirts', tags: [], availableForSale: true, totalInventory: 2,
          variants: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: {
            id: 'gid://shopify/ProductVariant/api-1', title: 'M', price: { amount: '1400.00', currencyCode: 'INR' },
            availableForSale: true, quantityAvailable: 2, selectedOptions: [{ name: 'Size', value: 'M' }],
          } }] },
          collections: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: {
            id: 'gid://shopify/Collection/api-1', handle: 'basics', title: 'Basics',
          } }] },
          images: { edges: [{ node: { url: 'https://cdn.shopify.com/api-shirt.jpg' } }] },
        } }, { node: {
          id: 'gid://shopify/Product/invalid-1', handle: 'sleeve-t-shirt', title: 'Sleeve T-Shirt',
          productType: 'T-Shirts', tags: [], availableForSale: true, totalInventory: 999,
          variants: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: {
            id: 'gid://shopify/ProductVariant/invalid-1', title: 'Free Size', price: { amount: '0.00', currencyCode: 'INR' },
            availableForSale: true, quantityAvailable: 999, selectedOptions: [{ name: 'Size', value: 'Free Size' }],
          } }] },
          collections: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [] },
          images: { edges: [] },
        } }],
      } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: { collections: {
      pageInfo: { hasNextPage: false, endCursor: null },
      edges: [{ node: { id: 'gid://shopify/Collection/api-1', handle: 'basics', title: 'Basics' } }],
    } } }), { status: 200 });
  };

  let statusCode = 200;
  let rawBody = '';
  const responseHeaders = {};
  const req = {
    method: 'GET', url: '/api/index?__apiPath=products',
    query: { __apiPath: 'products' },
    headers: { 'x-vercel-forwarded-for': '8.8.4.4' },
    socket: {},
  };
  const res = {
    setHeader(name, value) { responseHeaders[String(name).toLowerCase()] = value; },
    getHeader(name) { return responseHeaders[String(name).toLowerCase()]; },
    get statusCode() { return statusCode; },
    set statusCode(value) { statusCode = value; },
    end(chunk) { rawBody = String(chunk || ''); },
  };
  await vercelApiHandler(req, res);
  const body = JSON.parse(rawBody);
  assert.equal(req.url, '/api/products');
  assert.equal(statusCode, 200);
  assert.equal(body.count, 1);
  assert.equal(body.products[0].name, 'API Shirt');
  assert.equal(body.products[0].priceINR, 1400);
  assert.equal(body.products[0].images.primary, 'https://cdn.shopify.com/api-shirt.jpg');
  assert.equal(body.products[0].shopifyCollections[0].handle, 'basics');
  assert.equal(body.collections[0].handle, 'basics');
  assert.equal(body.meta.shopifyConfigured, true);
  assert.equal(body.meta.shopifyOperational, true);
  assert.equal(body.meta.shopifyCount, 1);
  assert.equal(body.meta.shopifyRejectedCount, 1);
  assert.deepEqual(body.products.map((product) => product.handle), ['api-shirt']);

  assert.equal(getProductRoutePath(body.products[0]), '/products/api-shirt');
  req.url = '/api/index?__apiPath=products/api-shirt';
  req.query = { __apiPath: 'products/api-shirt' };
  await vercelApiHandler(req, res);
  const detail = JSON.parse(rawBody);
  assert.equal(statusCode, 200);
  assert.equal(detail.product.handle, 'api-shirt');
});

test('fetchLiveShopifyCatalog never caches temporary failures and recovers when Shopify returns 200', async (t) => {
  const previousDomain = process.env.SHOPIFY_STORE_DOMAIN;
  const previousToken = process.env.SHOPIFY_STOREFRONT_TOKEN;
  const previousVercelEnv = process.env.VERCEL_ENV;
  delete process.env.VERCEL_ENV;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-recovery-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'secret-storefront-token-123';
  const originalFetch = globalThis.fetch;

  let failedProductRequest = false;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    if (request.query.includes('query GetProducts') && !failedProductRequest) {
      failedProductRequest = true;
      return new Response(
        JSON.stringify({ errors: [{ message: 'Unavailable Shop', extensions: { code: 'PAYMENT_REQUIRED' } }] }),
        { status: 402, headers: { 'content-type': 'application/json' } }
      );
    }
    if (request.query.includes('query GetCollections')) {
      return new Response(JSON.stringify({ data: { collections: { edges: [] } } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        data: {
          products: {
            pageInfo: { hasNextPage: false, endCursor: null },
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
                    pageInfo: { hasNextPage: false, endCursor: null },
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
                  collections: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [] },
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
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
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
  const previousPrivateToken = process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  const previousVercelEnv = process.env.VERCEL_ENV;
  delete process.env.VERCEL_ENV;
  const originalFetch = globalThis.fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousDomain === undefined) delete process.env.SHOPIFY_STORE_DOMAIN;
    else process.env.SHOPIFY_STORE_DOMAIN = previousDomain;
    if (previousToken === undefined) delete process.env.SHOPIFY_STOREFRONT_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_TOKEN = previousToken;
    if (previousPrivateToken === undefined) delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
    else process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = previousPrivateToken;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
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
  delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  const unconfigured = await invokeGraphql();
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.json.code, 'SHOPIFY_NOT_CONFIGURED');
  assert.deepEqual(unconfigured.json.missing, [
    'SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'SHOPIFY_STOREFRONT_TOKEN',
  ]);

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

test('/api/cart/verify and /api/v1/checkout/quote compute authoritative totals, coupons, and reject invalid carts', async (t) => {
  const keys = ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_STOREFRONT_TOKEN', 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN', 'VERCEL_ENV'];
  const prior = new Map(keys.map((key) => [key, process.env[key]]));
  delete process.env.VERCEL_ENV;
  delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  process.env.SHOPIFY_STORE_DOMAIN = 'trevori-cart-test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_TOKEN = 'synthetic-storefront-token';
  const originalFetch = globalThis.fetch;

  let currentUnitPrice = '1299';
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { node: {
    id: 'gid://shopify/ProductVariant/44',
    title: 'L / Noir',
    sku: 'SKU44',
    price: { amount: currentUnitPrice, currencyCode: 'INR' },
    availableForSale: true,
    quantityAvailable: 5,
    selectedOptions: [{ name: 'Size', value: 'L' }, { name: 'Color', value: 'Noir' }],
    product: {
      id: 'gid://shopify/Product/44',
      title: 'Noir Oversized Tee',
      handle: 'noir-oversized-tee',
      availableForSale: true,
      images: { edges: [{ node: { url: 'https://cdn.shopify.com/noir.jpg' } }] },
    },
  } } }), { status: 200 });

  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const postQuote = async (url, body) => {
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    await handleApiRequest(
      { method: 'POST', url, headers: {}, body },
      {
        setHeader(name, value) { headers[String(name).toLowerCase()] = value; },
        getHeader(name) { return headers[String(name).toLowerCase()]; },
        get statusCode() { return statusCode; },
        set statusCode(code) { statusCode = code; },
        end(chunk) { rawBody = String(chunk || ''); },
      }
    );
    return { status: statusCode, json: JSON.parse(rawBody) };
  };

  for (const url of ['/api/cart/verify', '/api/v1/checkout/quote']) {
    const emptyRes = await postQuote(url, { items: [] });
    assert.equal(emptyRes.status, 400);

    const invalidRes = await postQuote(url, {
      items: [{ productId: 'gid://shopify/Product/44', name: 'Tee', quantity: 0, unitPriceINR: 1299 }],
    });
    assert.equal(invalidRes.status, 400);

    currentUnitPrice = '900';
    const belowMinCoupon = await postQuote(url, {
      items: [{
        productId: 'gid://shopify/Product/44',
        selectedVariantId: 'gid://shopify/ProductVariant/44',
        name: 'Tampered',
        quantity: 1,
        unitPriceINR: 1,
      }],
      couponCode: 'TREVORI200',
    });
    assert.equal(belowMinCoupon.status, 200);
    assert.equal(belowMinCoupon.json.coupon, null);
    assert.deepEqual(belowMinCoupon.json.totals, {
      subtotalINR: 900,
      discountINR: 0,
      shippingINR: 150,
      totalINR: 1050,
    });

    currentUnitPrice = '1299';
    const validCoupon = await postQuote(url, {
      items: [{
        productId: 'gid://shopify/Product/44',
        selectedVariantId: 'gid://shopify/ProductVariant/44',
        name: 'Tampered',
        quantity: 1,
        unitPriceINR: 1,
      }],
      couponCode: 'TREVORI200',
    });
    assert.equal(validCoupon.status, 200);
    assert.equal(validCoupon.json.coupon?.code, 'TREVORI200');
    assert.deepEqual(validCoupon.json.totals, {
      subtotalINR: 1299,
      discountINR: 200,
      shippingINR: 150,
      totalINR: 1249,
    });

    const invalidCoupon = await postQuote(url, {
      items: [{
        productId: 'gid://shopify/Product/44',
        selectedVariantId: 'gid://shopify/ProductVariant/44',
        name: 'Noir Oversized Tee',
        quantity: 1,
        unitPriceINR: 1299,
      }],
      couponCode: 'NOTVALID',
    });
    assert.equal(invalidCoupon.status, 200);
    assert.equal(invalidCoupon.json.coupon, null);
    assert.deepEqual(invalidCoupon.json.totals, {
      subtotalINR: 1299,
      discountINR: 0,
      shippingINR: 150,
      totalINR: 1449,
    });

    const freeShipWithDiscount = await postQuote(url, {
      items: [{
        productId: 'gid://shopify/Product/44',
        selectedVariantId: 'gid://shopify/ProductVariant/44',
        name: 'Noir Oversized Tee',
        quantity: 2,
        unitPriceINR: 1,
      }],
      couponCode: 'TREVORI500',
    });
    assert.equal(freeShipWithDiscount.status, 200);
    assert.equal(freeShipWithDiscount.json.coupon?.code, 'TREVORI500');
    assert.deepEqual(freeShipWithDiscount.json.totals, {
      subtotalINR: 2598,
      discountINR: 500,
      shippingINR: 0,
      totalINR: 2098,
    });
  }
});
