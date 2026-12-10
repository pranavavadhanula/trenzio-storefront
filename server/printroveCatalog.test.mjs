import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCatalogSyncStats,
  fetchAllPaginated,
  fetchCompletePrintroveProductDetails,
  mapPrintroveProduct,
  refreshPrintroveToken,
  runCatalogPersistenceTransaction,
  syncPrintroveCatalogToDb,
  tryAcquirePrintroveCatalogLock,
  validatePrintroveProductSummaries,
} from './printrove.mjs';

test('Printrove pagination collects every page using only a mocked fetch', async () => {
  const requestedPages = [];
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    requestedPages.push(page);
    return new Response(JSON.stringify({
      products: [{ id: page * 10 }],
      meta: { last_page: 3 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const products = await fetchAllPaginated(
    (page) => `/external/products?page=${page}&per_page=20`,
    'products',
    { tokenOverride: 'test-only-token', fetchImpl }
  );
  assert.deepEqual(requestedPages, [1, 2, 3]);
  assert.deepEqual(products.map((product) => product.id), [10, 20, 30]);
});

test('Printrove product mapping includes images, authoritative price, size/color variants and inventory state', () => {
  const product = mapPrintroveProduct({
    id: 701,
    name: 'Overshized Cotton Tee',
    total_price: '450',
    base_price: '400',
    mockup: { front_mockup: 'https://cdn.example/front.png', back_mockup: 'https://cdn.example/back.png' },
    product: { id: 8001, category: "Men's T-Shirts", description: '240 GSM cotton' },
    variants: [
      { id: 901, sku: 'TEE-BLK-M', is_active: true, selling_price: '1299',
        color_normalized: { name: 'Black', hex: '#171717' }, size_normalized: 'M', product: { id: 9011 } },
      { id: 902, sku: 'TEE-IVY-L', is_active: true, selling_price: '1399',
        color_normalized: { name: 'Ivory', hex: '#F4F1EA' }, size_normalized: 'L', product: { id: 9012 } },
    ],
  }, {
    settings: { pricing_mode: 'variant_selling_price', auto_publish_complete: true },
    inventoryMap: new Map([[8001, { in_stock: true }]]),
    variantInventoryMap: new Map([
      ['8001:9011', { in_stock: true }],
      ['8001:9012', { in_stock: false }],
    ]),
  });

  assert.equal(product.id, 'printrove-701');
  assert.equal(product.images.primary, 'https://cdn.example/front.png');
  assert.equal(product.images.secondary, 'https://cdn.example/back.png');
  assert.equal(product.priceINR, 1299);
  assert.deepEqual(product.sizes, ['M', 'L']);
  assert.deepEqual(product.colors.map((color) => color.name), ['Black', 'Ivory']);
  assert.equal(product.variants[0].available, true);
  assert.equal(product.variants[1].available, false);
  assert.equal(product.publicationStatus, 'published');
  assert.equal(product.variants[0].id, '901');
  assert.equal(product.sourceHash.length, 64);
});

test('new and changed products are counted by stable Printrove ID without duplicate rows', () => {
  const existing = [{
    id: 'printrove-701',
    is_active: true,
    product_payload: { sourceHash: 'old-hash' },
  }];
  const products = [
    { id: 'printrove-701', sourceHash: 'new-hash', inStock: true, availableVariantCount: 2 },
    { id: 'printrove-702', sourceHash: 'same-hash', inStock: true, availableVariantCount: 1 },
  ];
  assert.deepEqual(calculateCatalogSyncStats(existing, products), {
    newProductsCount: 1,
    updatedProductsCount: 1,
    unavailableProductsCount: 0,
    archivedProductsCount: 0,
  });
  assert.throws(() => validatePrintroveProductSummaries([{ id: 701 }, { id: 701 }]), {
    code: 'INVALID_PRODUCT_IDENTIFIERS',
  });
  assert.doesNotThrow(() => validatePrintroveProductSummaries([{ id: 701 }, { id: 702 }]));
});

test('new colour and size variants keep their Printrove variant identifiers', () => {
  const mapped = mapPrintroveProduct({
    id: 703,
    name: 'Atelier Tee',
    variants: [
      { id: 910, is_active: true, selling_price: 1500, color_normalized: { name: 'Black' }, size_normalized: 'M', mockup: { front_mockup: 'https://img.example/black.png' } },
      { id: 911, is_active: true, selling_price: 1500, color_normalized: { name: 'Ivory' }, size_normalized: 'L', mockup: { front_mockup: 'https://img.example/ivory.png' } },
    ],
  }, {
    settings: { pricing_mode: 'variant_selling_price', auto_publish_complete: true },
    inventoryMap: new Map([[0, { in_stock: true }]]),
  });
  assert.deepEqual(mapped.variants.map((variant) => variant.id), ['910', '911']);
  assert.deepEqual(mapped.colors.map((color) => color.name), ['Black', 'Ivory']);
  assert.deepEqual(mapped.sizes, ['M', 'L']);
});

test('Printrove availability and explicit publication status are respected', () => {
  const mapped = mapPrintroveProduct({
    id: 704,
    name: 'Archived Tee',
    status: 'archived',
    variants: [
      { id: 912, is_active: true, selling_price: 1400, color_normalized: { name: 'Black' }, size_normalized: 'M', mockup: { front_mockup: 'https://img.example/front.png' } },
    ],
  }, {
    settings: { pricing_mode: 'variant_selling_price', auto_publish_complete: true },
    inventoryMap: new Map([[0, { in_stock: false }]]),
  });
  assert.equal(mapped.publicationStatus, 'archived');
  assert.equal(mapped.inStock, false);
  assert.equal(mapped.variants[0].available, false);
  assert.equal(calculateCatalogSyncStats([], [mapped]).unavailableProductsCount, 1);
});

test('draft products reported by Printrove stay unpublished', () => {
  const mapped = mapPrintroveProduct({
    id: 705,
    name: 'Draft Tee',
    publication_status: 'draft',
    variants: [
      { id: 913, is_active: true, selling_price: 1400, color_normalized: { name: 'Black' }, size_normalized: 'M', mockup: { front_mockup: 'https://img.example/front.png' } },
    ],
  }, {
    settings: { pricing_mode: 'variant_selling_price', auto_publish_complete: true },
    inventoryMap: new Map([[0, { in_stock: true }]]),
  });
  assert.equal(mapped.publicationStatus, 'draft');
});

test('malformed or unavailable Printrove pages fail without becoming an empty catalog', async () => {
  const unavailableFetch = async () => new Response('temporarily unavailable', { status: 503 });
  await assert.rejects(
    fetchAllPaginated((page) => `/external/products?page=${page}`, 'products', {
      tokenOverride: 'test-only-token',
      fetchImpl: unavailableFetch,
    })
  );

  const malformedFetch = async () => new Response(JSON.stringify({ products: 'not-a-list', meta: { last_page: 1 } }), { status: 200 });
  await assert.rejects(
    fetchAllPaginated((page) => `/external/products?page=${page}`, 'products', {
      tokenOverride: 'test-only-token',
      fetchImpl: malformedFetch,
    }),
    { code: 'INCOMPLETE_CATALOG_RESPONSE' }
  );
});

test('a failed product detail request aborts the snapshot rather than writing a partial product', async () => {
  await assert.rejects(
    fetchCompletePrintroveProductDetails([{ id: 706 }], async () => null),
    { code: 'INCOMPLETE_PRODUCT_DETAILS' }
  );
});

test('archived products are identified for soft archival and existing rows stay intact', () => {
  assert.deepEqual(calculateCatalogSyncStats(
    [{ id: 'printrove-707', is_active: true, product_payload: { sourceHash: 'unchanged' } }],
    []
  ), {
    newProductsCount: 0,
    updatedProductsCount: 0,
    unavailableProductsCount: 0,
    archivedProductsCount: 1,
  });
});

test('database write failures roll the catalog transaction back', async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql);
      if (sql === 'INSERT product') throw new Error('mock database unavailable');
      return { rows: [] };
    },
  };
  await assert.rejects(
    runCatalogPersistenceTransaction(client, async (query) => query('INSERT product')),
    /mock database unavailable/
  );
  assert.deepEqual(statements, ['BEGIN', 'INSERT product', 'ROLLBACK']);
});

test('Postgres advisory lock lets only one concurrent catalog sync proceed', async () => {
  const first = { query: async () => ({ rows: [{ locked: true }] }) };
  const second = { query: async () => ({ rows: [{ locked: false }] }) };
  assert.equal(await tryAcquirePrintroveCatalogLock(first), true);
  assert.equal(await tryAcquirePrintroveCatalogLock(second), false);
});

test('expired API credentials can refresh with the supported refresh-token flow', async () => {
  const oldAccess = process.env.PRINTROVE_API_TOKEN;
  const oldRefresh = process.env.PRINTROVE_REFRESH_TOKEN;
  const refreshed = `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url')}.signature`;
  process.env.PRINTROVE_API_TOKEN = 'expired-test-access-token';
  process.env.PRINTROVE_REFRESH_TOKEN = 'test-refresh-token';
  let calledUrl = '';
  try {
    const result = await refreshPrintroveToken({
      force: true,
      fetchImpl: async (url) => {
        calledUrl = String(url);
        return new Response(JSON.stringify({ access_token: refreshed, refresh_token: 'rotated-test-refresh-token' }), { status: 200 });
      },
    });
    assert.match(calledUrl, /\/external\/token\/refresh$/);
    assert.equal(result.accessToken, refreshed);
    assert.equal(result.refreshToken, 'rotated-test-refresh-token');
  } finally {
    if (oldAccess === undefined) delete process.env.PRINTROVE_API_TOKEN;
    else process.env.PRINTROVE_API_TOKEN = oldAccess;
    if (oldRefresh === undefined) delete process.env.PRINTROVE_REFRESH_TOKEN;
    else process.env.PRINTROVE_REFRESH_TOKEN = oldRefresh;
  }
});

test('mocked Printrove-to-storefront sync returns a sale-ready product without a database write', async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(String(url));
    requests.push(parsed.pathname + parsed.search);
    if (parsed.pathname === '/api/external/products' && parsed.searchParams.has('page')) {
      return new Response(JSON.stringify({
        products: [{ id: 8801 }],
        meta: { last_page: 1 },
      }), { status: 200 });
    }
    if (parsed.pathname === '/api/external/inventory' && parsed.searchParams.has('page')) {
      return new Response(JSON.stringify({
        products: [{ id: 9901, in_stock: true }],
        meta: { last_page: 1 },
      }), { status: 200 });
    }
    if (parsed.pathname === '/api/external/designs') {
      return new Response(JSON.stringify({ designs: [], meta: { last_page: 1 } }), { status: 200 });
    }
    if (parsed.pathname === '/api/external/categories') {
      return new Response(JSON.stringify({ categories: [] }), { status: 200 });
    }
    if (parsed.pathname === '/api/external/products/8801') {
      return new Response(JSON.stringify({ product: {
        id: 8801,
        name: 'New Printrove Hoodie',
        total_price: '600',
        product: { id: 9901, category: 'Hoodies', description: 'Premium cotton hoodie' },
        mockup: { front_mockup: 'https://cdn.example/hoodie-front.png', back_mockup: 'https://cdn.example/hoodie-back.png' },
        variants: [{
          id: 9811,
          is_active: true,
          selling_price: '1999',
          color_normalized: { name: 'Black', hex: '#111111' },
          size_normalized: 'M',
          product: { id: 9911 },
          mockup: { front_mockup: 'https://cdn.example/hoodie-front.png' },
        }],
      } }), { status: 200 });
    }
    if (parsed.pathname === '/api/external/inventory' && parsed.searchParams.has('product_id')) {
      return new Response(JSON.stringify({ product: { variants: [{ id: 9911, in_stock: true }] } }), { status: 200 });
    }
    throw new Error(`Unexpected mocked Printrove request: ${parsed.pathname}${parsed.search}`);
  };

  const result = await syncPrintroveCatalogToDb({
    reason: 'mocked_end_to_end',
    tokenOverride: 'test-only-token',
    fetchImpl,
  });
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].id, 'printrove-8801');
  assert.equal(result.products[0].name, 'New Printrove Hoodie');
  assert.equal(result.products[0].images.primary, 'https://cdn.example/hoodie-front.png');
  // The current server-side pricing policy applies its default margin to supplier cost.
  assert.equal(result.products[0].priceINR, 1499);
  assert.equal(result.products[0].variants[0].id, '9811');
  assert.equal(result.products[0].variants[0].available, true);
  assert.equal(result.stats.newProductsCount, 1);
  assert.ok(requests.includes('/api/external/products/8801'));
});
