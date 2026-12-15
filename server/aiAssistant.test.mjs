import test from 'node:test';
import assert from 'node:assert/strict';
import { slimProductForTool } from './aiAssistant.mjs';

test('AI product links use Shopify handles instead of GraphQL IDs', () => {
  const product = slimProductForTool({
    id: 'gid://shopify/Product/15614145200445',
    handle: 'relaxed-fit-tee',
    source: 'shopify',
    name: 'Relaxed Fit Tee',
    category: 'T-Shirts',
    gender: 'Unisex',
    priceINR: 1299,
    inStock: true,
    stockCount: 4,
    colors: [{ name: 'Black' }],
    sizes: ['M'],
    variants: [{ color: 'Black', size: 'M', priceINR: 1299, available: true }],
  });

  assert.equal(product.url, '/products/relaxed-fit-tee');
  assert.equal(product.url.includes('gid://shopify'), false);
});
