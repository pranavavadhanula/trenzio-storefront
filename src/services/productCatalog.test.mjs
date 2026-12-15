import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSingleFlight,
  getCatalogRenderState,
  getProductRoutePath,
  isCustomerReadyShopifyProduct,
  resolveProductByRoute,
} from './productCatalog.mjs';

const validProduct = {
  id: 'gid://shopify/Product/11',
  handle: 'preview-tee',
  name: 'Preview Tee',
  source: 'shopify',
  priceINR: 1299,
  images: { primary: 'https://cdn.shopify.com/preview-tee.jpg' },
  sizes: ['M'],
  inStock: true,
  variants: [{ id: 'gid://shopify/ProductVariant/22', size: 'M', priceINR: 1299, available: true }],
};

test('Shopify product routes use the handle and resolve to the matching product', () => {
  assert.equal(getProductRoutePath(validProduct), '/products/preview-tee');
  assert.equal(resolveProductByRoute([validProduct], 'preview-tee'), validProduct);
  assert.equal(resolveProductByRoute([validProduct], encodeURIComponent('preview-tee')), validProduct);
});

test('products without handles do not generate Shopify product routes', () => {
  assert.equal(getProductRoutePath({ ...validProduct, handle: '' }), '');
});

test('customer catalog rejects Shopify products with invalid price, image, variants, or availability', () => {
  assert.equal(isCustomerReadyShopifyProduct(validProduct), true);
  for (const product of [
    { ...validProduct, priceINR: 0 },
    { ...validProduct, images: { primary: '' } },
    { ...validProduct, variants: [] },
    { ...validProduct, inStock: false },
    { ...validProduct, variants: [{ ...validProduct.variants[0], available: undefined }] },
    { ...validProduct, variants: [{ ...validProduct.variants[0], priceINR: 0 }] },
    { ...validProduct, sizes: [] },
  ]) assert.equal(isCustomerReadyShopifyProduct(product), false);
});

test('Shopify product routes never fall back to a GraphQL ID', () => {
  assert.equal(getProductRoutePath({ ...validProduct, handle: undefined }), '');
  assert.equal(resolveProductByRoute([validProduct], validProduct.id), undefined);
});

test('homepage catalog state waits for initial products instead of showing an empty state', () => {
  assert.equal(getCatalogRenderState(true, []), 'loading');
  assert.equal(getCatalogRenderState(true, [validProduct]), 'ready');
  assert.equal(getCatalogRenderState(false, []), 'empty');
});

test('catalog requests share one in-flight operation and allow a fresh request afterward', async () => {
  const runSingleFlight = createSingleFlight();
  let calls = 0;
  let finish;
  const task = () => {
    calls += 1;
    return new Promise((resolve) => { finish = resolve; });
  };
  const first = runSingleFlight(task);
  const second = runSingleFlight(task);
  await Promise.resolve();
  assert.equal(calls, 1);
  finish('loaded');
  assert.equal(await first, 'loaded');
  assert.equal(await second, 'loaded');
  assert.equal(await runSingleFlight(async () => { calls += 1; return 'fresh'; }), 'fresh');
  assert.equal(calls, 2);
});
