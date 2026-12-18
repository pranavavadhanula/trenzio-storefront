/**
 * Server-side Shopify Storefront API client.
 *
 * The Storefront access token is read only from the server environment. It is
 * never bundled into the browser and is never returned in an API response.
 */

import crypto from 'node:crypto';
import { getPool, isDatabaseConfigured } from './db.mjs';
import { assertPaymentSchemaReady } from './paymentSchema.mjs';
import { getTrustedShopifyBuyerIp } from './shopifyBuyerIp.mjs';
import { isCustomerReadyShopifyProduct } from '../src/services/productCatalog.mjs';

const DEFAULT_API_VERSION = '2026-10';
const MAX_LINE_ITEMS = 100;
const MAX_QUANTITY_PER_LINE = 99;

export class ShopifyConfigError extends Error {
  constructor(
    message = 'Shopify is not configured for this deployment. Set its server-side Storefront configuration.',
    { code = 'SHOPIFY_NOT_CONFIGURED', missing = [] } = {}
  ) {
    super(message);
    this.name = 'ShopifyConfigError';
    this.status = 503;
    this.code = code;
    if (Array.isArray(missing) && missing.length > 0) {
      this.missing = missing;
    }
  }
}

export class ShopifyRequestError extends Error {
  constructor(message, status = 400, { code = 'SHOPIFY_REQUEST_ERROR' } = {}) {
    super(message);
    this.name = 'ShopifyRequestError';
    this.status = status;
    this.code = code;
  }
}

function normalizeDomain(value) {
  return String(value || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.+$/, '');
}

function normalizeApiVersion(value) {
  const version = String(value || '').trim();
  return /^\d{4}-\d{2}$/.test(version) ? version : DEFAULT_API_VERSION;
}

function scopedEnvName(name) {
  return String(process.env.VERCEL_ENV || '').toLowerCase() === 'preview' ? `PREVIEW_${name}` : name;
}

function deploymentEnv(name) {
  return process.env[scopedEnvName(name)];
}

function classifyShopifyError(status, parsedJson) {
  const firstMsg = parsedJson?.errors?.map((e) => e?.message).filter(Boolean).join('; ');
  const extCode = String(parsedJson?.errors?.[0]?.extensions?.code || '').trim();

  if (status === 402 || extCode === 'PAYMENT_REQUIRED') {
    return {
      code: 'SHOPIFY_SHOP_UNAVAILABLE',
      message: firstMsg
        ? `Shopify store is unavailable (${firstMsg}). Check Shopify billing or plan status in Shopify Admin.`
        : 'Shopify store is currently unavailable (billing/plan required in Shopify Admin).',
    };
  }
  if (status === 401) {
    return {
      code: 'SHOPIFY_UNAUTHORIZED',
      message: 'Shopify rejected this deployment’s Storefront access token. Verify its token and Storefront API permissions.',
    };
  }
  if (status === 403) {
    return {
      code: 'SHOPIFY_FORBIDDEN',
      message: 'Shopify denied access for this deployment’s token. Verify Storefront API scopes in Shopify Admin.',
    };
  }
  if (status === 404) {
    return {
      code: 'SHOPIFY_NOT_FOUND',
      message: 'Shopify Storefront endpoint was not found. Verify this deployment’s store domain and API version.',
    };
  }
  if (status === 429) {
    return {
      code: 'SHOPIFY_RATE_LIMITED',
      message: 'Shopify Storefront API rate limit reached. Please retry shortly.',
    };
  }
  return {
    code: extCode || 'SHOPIFY_UPSTREAM_ERROR',
    message: firstMsg || `Shopify API returned HTTP ${status}.`,
  };
}

/**
 * Reads the Shopify configuration once so every caller gets the same
 * fail-closed behaviour. Missing values throw a 503, never a silent fallback.
 */
export function getShopifyConfig() {
  const storeDomain = normalizeDomain(deploymentEnv('SHOPIFY_STORE_DOMAIN'));
  const privateStorefrontToken = String(deploymentEnv('SHOPIFY_STOREFRONT_PRIVATE_TOKEN') || '').trim();
  const publicStorefrontToken = String(deploymentEnv('SHOPIFY_STOREFRONT_TOKEN') || '').trim();
  const storefrontAccessToken = privateStorefrontToken || publicStorefrontToken;

  const missing = [];
  if (!storeDomain) missing.push(scopedEnvName('SHOPIFY_STORE_DOMAIN'));
  if (!storefrontAccessToken) {
    missing.push(scopedEnvName('SHOPIFY_STOREFRONT_PRIVATE_TOKEN'), scopedEnvName('SHOPIFY_STOREFRONT_TOKEN'));
  }

  if (missing.length > 0) {
    throw new ShopifyConfigError(
      `Shopify is not configured. Missing ${missing.join(' and ')} on the server.`,
      { code: 'SHOPIFY_NOT_CONFIGURED', missing }
    );
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(storeDomain)) {
    throw new ShopifyConfigError(
      'SHOPIFY_STORE_DOMAIN is invalid. Use the store hostname, for example your-store.myshopify.com.',
      { code: 'SHOPIFY_INVALID_DOMAIN' }
    );
  }

  return {
    storeDomain,
    storefrontAccessToken,
    storefrontTokenHeader: privateStorefrontToken
      ? 'Shopify-Storefront-Private-Token'
      : 'X-Shopify-Storefront-Access-Token',
    apiVersion: normalizeApiVersion(deploymentEnv('SHOPIFY_API_VERSION')),
  };
}

async function requestShopify(config, query, variables, { req } = {}) {
  let response;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    [config.storefrontTokenHeader || 'X-Shopify-Storefront-Access-Token']: config.storefrontAccessToken,
  };
  if (config.storefrontTokenHeader === 'Shopify-Storefront-Private-Token') {
    headers['Shopify-Storefront-Buyer-IP'] = getTrustedShopifyBuyerIp(req);
  }

  try {
    response = await fetch(`https://${config.storeDomain}/api/${config.apiVersion}/graphql.json`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables: variables || {} }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ShopifyRequestError('Shopify request timed out. Please try again shortly.', 504, {
        code: 'SHOPIFY_TIMEOUT',
      });
    }
    // Do not include the original error: it can contain request details.
    throw new ShopifyRequestError('Could not reach Shopify. Please try again shortly.', 502, {
      code: 'SHOPIFY_UPSTREAM_UNREACHABLE',
    });
  }

  const body = await response.text();
  return {
    status: response.status,
    body,
    contentType: response.headers.get('content-type') || 'application/json; charset=utf-8',
  };
}

/**
 * Proxies a GraphQL query to Shopify and returns the raw upstream response.
 * The caller is responsible for forwarding the status and body.
 */
export async function shopifyGraphql(query, variables = {}, { req } = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new ShopifyRequestError('Missing GraphQL query.', 400, { code: 'SHOPIFY_MISSING_QUERY' });
  }

  const upstream = await requestShopify(getShopifyConfig(), query, variables, { req });
  let parsed = null;
  try {
    parsed = JSON.parse(upstream.body);
  } catch {
    parsed = null;
  }

  if (upstream.status >= 200 && upstream.status < 300) {
    if (parsed !== null) {
      return upstream;
    }
    throw new ShopifyRequestError('Shopify returned an invalid response.', 502, {
      code: 'SHOPIFY_INVALID_RESPONSE',
    });
  }

  // Forward structured GraphQL errors with safe diagnostic metadata while keeping
  // the upstream non-2xx HTTP status so failures are never masked as success.
  if (parsed && typeof parsed === 'object') {
    const classified = classifyShopifyError(upstream.status, parsed);
    return {
      status: upstream.status,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        error: classified.message,
        code: classified.code,
        upstreamStatus: upstream.status,
        ...(Array.isArray(parsed.errors) ? { errors: parsed.errors } : {}),
      }),
    };
  }

  const classified = classifyShopifyError(upstream.status, null);
  throw new ShopifyRequestError(classified.message, upstream.status >= 400 ? upstream.status : 502, {
    code: classified.code,
  });
}

const CART_CREATE_MUTATION = `
  mutation CartCreate($input: CartInput!) {
    cartCreate(input: $input) {
      cart {
        id
        checkoutUrl
      }
      userErrors {
        field
        message
      }
    }
  }
`;

function normalizeLineItems(lineItems) {
  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    throw new ShopifyRequestError('Your shopping bag is empty.');
  }

  if (lineItems.length > MAX_LINE_ITEMS) {
    throw new ShopifyRequestError('Too many line items in one checkout.');
  }

  return lineItems.map((item) => {
    const variantId = String(item?.variantId || '').trim();
    const quantity = Number(item?.quantity);

    if (!variantId) {
      throw new ShopifyRequestError('A product variant is missing from the bag.');
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_LINE) {
      throw new ShopifyRequestError('A product quantity in the bag is invalid.');
    }

    return { variantId, quantity };
  });
}

/**
 * Creates a Shopify cart and returns its hosted checkout URL.
 * Falls back to Shopify's token-free cart permalink if cartCreate is rejected.
 */
export async function createShopifyCheckoutUrl(lineItems, { countryCode = 'IN', discountCode, req } = {}) {
  const config = getShopifyConfig();
  const items = normalizeLineItems(lineItems);

  const input = {
    lines: items.map((item) => ({
      merchandiseId: item.variantId.startsWith('gid://')
        ? item.variantId
        : `gid://shopify/ProductVariant/${item.variantId}`,
      quantity: item.quantity,
    })),
    buyerIdentity: {
      countryCode: String(countryCode || 'IN').trim().toUpperCase().slice(0, 2) || 'IN',
    },
  };

  const code = String(discountCode || '').trim();
  if (code) {
    input.discountCodes = [code];
  }

  try {
    const upstream = await requestShopify(config, CART_CREATE_MUTATION, { input }, { req });

    if (upstream.status >= 200 && upstream.status < 300) {
      const json = JSON.parse(upstream.body);
      const payload = json?.data?.cartCreate;
      const checkoutUrl = payload?.cart?.checkoutUrl;

      if (typeof checkoutUrl === 'string' && checkoutUrl.startsWith('https://')) {
        return checkoutUrl;
      }

      const userError = payload?.userErrors?.find((error) => error?.message);
      if (userError) {
        console.warn('[shopify] cartCreate rejected:', userError.message);
      }
    } else {
      console.warn(`[shopify] cartCreate failed with status ${upstream.status}`);
    }
  } catch (error) {
    console.warn('[shopify] cartCreate failed, using cart permalink fallback:', error?.message || 'unknown error');
  }

  const cleanItems = items.map((item) => {
    const rawId = item.variantId.replace('gid://shopify/ProductVariant/', '').replace(/^prod_/, '');
    return `${encodeURIComponent(rawId)}:${item.quantity}`;
  });
  const discount = code ? `&discount=${encodeURIComponent(code)}` : '';

  return `https://${config.storeDomain}/cart/${cleanItems.join(',')}?currency=INR${discount}`;
}

const SHOPIFY_COLOR_HEX = {
  black: '#171717',
  'obsidian black': '#171717',
  white: '#F8F8F6',
  ivory: '#F4F1EA',
  'ecru ivory': '#F4F1EA',
  beige: '#D8CBB8',
  taupe: '#B9AA96',
  'warm taupe': '#B9AA96',
  grey: '#A3A3A3',
  gray: '#A3A3A3',
  'ash grey': '#C9C9C9',
  charcoal: '#363636',
  navy: '#1E293B',
  'navy blue': '#1E293B',
  blue: '#2563EB',
  olive: '#556B2F',
  'olive green': '#556B2F',
  green: '#2E5A44',
  'forest green': '#2E5A44',
  red: '#B91C1C',
  crimson: '#991B1B',
  'crimson red': '#991B1B',
  maroon: '#6B1D2F',
  brown: '#6B4423',
};

function resolveShopifyColorHex(name) {
  const key = String(name || '').trim().toLowerCase();
  if (SHOPIFY_COLOR_HEX[key]) return SHOPIFY_COLOR_HEX[key];
  for (const [candidate, hex] of Object.entries(SHOPIFY_COLOR_HEX)) {
    if (key.includes(candidate)) return hex;
  }
  return '#706B64';
}

function inferShopifyCategory(productType, tags = []) {
  const raw = `${productType || ''} ${(Array.isArray(tags) ? tags : []).join(' ')}`.toLowerCase();
  if (raw.includes('oversized')) return 'Oversized Tees';
  if (raw.includes('hoodie')) return 'Hoodies';
  if (raw.includes('sweatshirt') || raw.includes('fleece') || raw.includes('knit')) return 'Sweatshirts';
  if (raw.includes('pant') || raw.includes('cargo') || raw.includes('trouser') || raw.includes('denim')) return 'Pants';
  if (raw.includes('jacket') || raw.includes('outerwear') || raw.includes('coat')) return 'Jackets';
  if (raw.includes('traditional') || raw.includes('kurta') || raw.includes('bandhgala') || raw.includes('lehenga') || raw.includes('saree')) return 'Traditional';
  if (raw.includes('footwear') || raw.includes('shoe') || raw.includes('sneaker')) return 'Footwear';
  if (raw.includes('accessor') || raw.includes('bag') || raw.includes('cap') || raw.includes('mug') || raw.includes('bottle')) return 'Accessories';
  return productType || 'T-Shirts';
}

const GET_LIVE_PRODUCTS_QUERY = `
  query GetProducts($first: Int!, $after: String) {
    products(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          id
          handle
          title
          description
          productType
          tags
          availableForSale
          totalInventory
          onlineStoreUrl
          variants(first: 20) {
            pageInfo { hasNextPage endCursor }
            edges {
              node {
                id
                title
                sku
                price {
                  amount
                  currencyCode
                }
                availableForSale
                quantityAvailable
                image {
                  url
                }
                selectedOptions {
                  name
                  value
                }
              }
            }
          }
          collections(first: 10) {
            pageInfo { hasNextPage endCursor }
            edges { node { id handle title } }
          }
          images(first: 8) {
            edges {
              node {
                url
                altText
              }
            }
          }
        }
      }
    }
  }
`;

const GET_PRODUCT_VARIANTS_QUERY = `
  query GetProductVariants($id: ID!, $first: Int!, $after: String) {
    node(id: $id) {
      ... on Product {
        variants(first: $first, after: $after) {
          pageInfo { hasNextPage endCursor }
          edges { node {
            id title sku price { amount currencyCode } availableForSale quantityAvailable
            image { url } selectedOptions { name value }
          } }
        }
      }
    }
  }
`;

const GET_PRODUCT_COLLECTIONS_QUERY = `
  query GetProductCollections($id: ID!, $first: Int!, $after: String) {
    node(id: $id) {
      ... on Product {
        collections(first: $first, after: $after) {
          pageInfo { hasNextPage endCursor }
          edges { node { id handle title } }
        }
      }
    }
  }
`;

const GET_LIVE_COLLECTIONS_QUERY = `
  query GetCollections($first: Int!, $after: String) {
    collections(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      edges { node { id handle title } }
    }
  }
`;

const GET_CHECKOUT_VARIANT_QUERY = `
  query CheckoutVariant($id: ID!) {
    node(id: $id) {
      ... on ProductVariant {
        id
        title
        sku
        price { amount currencyCode }
        availableForSale
        quantityAvailable
        selectedOptions { name value }
        product {
          id
          title
          handle
          availableForSale
          images(first: 1) { edges { node { url } } }
        }
      }
    }
  }
`;

/** Resolve a checkout line against live Shopify data; client prices are ignored. */
export async function resolveShopifyCheckoutLine(item, { req } = {}) {
  const variantId = String(item?.shopifyVariantId || item?.selectedVariantId || '');
  const productId = String(item?.productId || '');
  if (!variantId.startsWith('gid://shopify/ProductVariant/') || !productId.startsWith('gid://shopify/Product/')) {
    throw new ShopifyRequestError('Please refresh your bag and select a valid product variant.', 400);
  }
  const config = getShopifyConfig();
  const upstream = await requestShopify(config, GET_CHECKOUT_VARIANT_QUERY, { id: variantId }, { req });
  let json;
  try { json = JSON.parse(upstream.body); } catch { json = null; }
  const variant = json?.data?.node;
  if (upstream.status < 200 || upstream.status >= 300 || json?.errors?.length || !variant || variant.product?.id !== productId) {
    throw new ShopifyRequestError('This product variant could not be verified. Please refresh your bag.', 409);
  }
  if (!variant.availableForSale || (Number.isFinite(variant.quantityAvailable) && variant.quantityAvailable < item.quantity)) {
    throw new ShopifyRequestError('This product variant is no longer available in the requested quantity.', 409);
  }
  const productImageUrl = variant.product?.images?.edges?.[0]?.node?.url;
  let hasValidProductImage = false;
  try { hasValidProductImage = new URL(productImageUrl).protocol === 'https:'; } catch { /* Missing or malformed image. */ }
  if (!variant.product?.handle || variant.product.availableForSale !== true || !hasValidProductImage) {
    throw new ShopifyRequestError('This product is incomplete and cannot currently be checked out.', 409);
  }
  const amount = Number(variant.price?.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0 || variant.price?.currencyCode !== 'INR') {
    throw new ShopifyRequestError('This product cannot currently be checked out in INR.', 409);
  }
  const options = Array.isArray(variant.selectedOptions) ? variant.selectedOptions : [];
  const option = (names, fallback) => options.find((o) => names.includes(String(o.name).toLowerCase()))?.value || fallback;
  return {
    ...item,
    productId,
    selectedVariantId: variant.id,
    name: variant.product.title,
    size: option(['size', 'fit'], variant.title),
    color: option(['color', 'colour', 'shade', 'finish'], 'Default'),
    sku: variant.sku || undefined,
    unitPriceINR: amount,
    source: 'shopify',
  };
}

let shopifyCatalogCache = null;
let shopifyCatalogCacheAt = 0;
let shopifyCatalogCacheDomain = '';
const SHOPIFY_CACHE_TTL_MS = 30 * 1000;

/**
 * Fetches and normalizes live Shopify products directly on the server.
 * Never fabricates stock, variants, prices, or colors.
 */
const SHOPIFY_CATALOG_PAGE_LIMIT = 100;

function parseCatalogINR(price) {
  if (String(price?.currencyCode || '').toUpperCase() !== 'INR') return 0;
  const amount = Number(price?.amount);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

async function requestCatalogData(config, queryText, variables, req) {
  const upstream = await requestShopify(config, queryText, variables, { req });
  let json = null;
  try { json = JSON.parse(upstream.body); } catch { json = null; }
  if (upstream.status >= 200 && upstream.status < 300 && json?.data && !json.errors?.length) return json.data;
  const classified = classifyShopifyError(upstream.status, json);
  throw new ShopifyRequestError(classified.message, upstream.status >= 400 ? upstream.status : 502, {
    code: classified.code,
  });
}

function connectionNodes(connection, label) {
  if (!connection || !Array.isArray(connection.edges)) {
    throw new ShopifyRequestError(`Shopify returned an invalid ${label} connection.`, 502, {
      code: 'SHOPIFY_INVALID_RESPONSE',
    });
  }
  return connection.edges.map((edge) => edge?.node).filter(Boolean);
}

function uniqueShopifyNodes(nodes) {
  const seen = new Set();
  return nodes.filter((node) => {
    const id = String(node?.id || '').trim();
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function incompleteShopifyPagination(label) {
  return new ShopifyRequestError(`Shopify ${label} pagination did not complete safely.`, 502, {
    code: 'SHOPIFY_PAGINATION_INCOMPLETE',
  });
}

async function fetchRootShopifyConnection(config, queryText, field, first, req) {
  const nodes = [];
  let cursor = null;
  const cursors = new Set();
  for (let page = 0; page < SHOPIFY_CATALOG_PAGE_LIMIT; page += 1) {
    const data = await requestCatalogData(config, queryText, { first, after: cursor }, req);
    const connection = data[field];
    nodes.push(...connectionNodes(connection, field));
    if (!connection.pageInfo?.hasNextPage) return uniqueShopifyNodes(nodes);
    cursor = connection.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor)) throw incompleteShopifyPagination(field);
    cursors.add(cursor);
  }
  throw incompleteShopifyPagination(field);
}

async function fetchRemainingProductConnection(config, product, field, req) {
  const initial = product[field];
  const nodes = connectionNodes(initial, `product ${field}`);
  if (!initial.pageInfo?.hasNextPage) return uniqueShopifyNodes(nodes);
  let cursor = initial.pageInfo.endCursor;
  const cursors = new Set();
  const queryText = field === 'variants' ? GET_PRODUCT_VARIANTS_QUERY : GET_PRODUCT_COLLECTIONS_QUERY;
  for (let page = 0; page < SHOPIFY_CATALOG_PAGE_LIMIT; page += 1) {
    if (!cursor || cursors.has(cursor)) throw incompleteShopifyPagination(`product ${field}`);
    cursors.add(cursor);
    const data = await requestCatalogData(config, queryText, { id: product.id, first: 250, after: cursor }, req);
    const connection = data?.node?.[field];
    nodes.push(...connectionNodes(connection, `product ${field}`));
    if (!connection.pageInfo?.hasNextPage) return uniqueShopifyNodes(nodes);
    cursor = connection.pageInfo.endCursor;
  }
  throw incompleteShopifyPagination(`product ${field}`);
}

async function mapWithConcurrency(items, limit, mapper) {
  const result = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      result[index] = await mapper(items[index]);
    }
  }));
  return result;
}

/** Fetches published Shopify catalog data without inventing products or optional fields. */
export async function fetchLiveShopifyCatalog(forceRefresh = false, { req } = {}) {
  const now = Date.now();
  let config;
  try {
    config = getShopifyConfig();
  } catch (err) {
    return {
      configured: false,
      products: [],
      collections: [],
      error: err?.message || 'Shopify is not configured.',
      code: err?.code || 'SHOPIFY_NOT_CONFIGURED',
      status: err?.status || 503,
      ...(Array.isArray(err?.missing) ? { missingEnv: err.missing } : {}),
    };
  }

  if (!forceRefresh && shopifyCatalogCache && shopifyCatalogCacheDomain === config.storeDomain &&
      now - shopifyCatalogCacheAt < SHOPIFY_CACHE_TTL_MS) return shopifyCatalogCache;

  try {
    const [products, rawCollections] = await Promise.all([
      fetchRootShopifyConnection(config, GET_LIVE_PRODUCTS_QUERY, 'products', 20, req),
      fetchRootShopifyConnection(config, GET_LIVE_COLLECTIONS_QUERY, 'collections', 100, req),
    ]);
    const collectionById = new Map(rawCollections.map((item) => [item.id, {
      id: item.id, handle: item.handle, title: item.title,
    }]));
    const hydrated = await mapWithConcurrency(products, 4, async (node) => {
      const [variants, productCollections] = await Promise.all([
        fetchRemainingProductConnection(config, node, 'variants', req),
        fetchRemainingProductConnection(config, node, 'collections', req),
      ]);
      const collections = productCollections.map((item) => ({ id: item.id, handle: item.handle, title: item.title }));
      for (const item of collections) if (!collectionById.has(item.id)) collectionById.set(item.id, item);
      return { ...node, variants, collections };
    });

    const mapped = hydrated.map((node) => {
      const variantNodes = node.variants;
      const images = (node.images?.edges || []).map((edge) => edge?.node?.url).filter(Boolean);
      const variants = variantNodes.map((variant) => {
        const options = Array.isArray(variant.selectedOptions) ? variant.selectedOptions : [];
        const colorOption = options.find((item) => ['color', 'colour', 'shade', 'finish'].includes(String(item.name).toLowerCase()));
        const sizeOption = options.find((item) => ['size', 'fit'].includes(String(item.name).toLowerCase()));
        return {
          id: variant.id,
          color: colorOption?.value?.trim() || 'Default',
          size: sizeOption?.value?.trim() || (variant.title !== 'Default Title' ? variant.title : 'Free Size'),
          priceINR: parseCatalogINR(variant.price),
          available: Boolean(variant.availableForSale),
          quantityAvailable: variant.quantityAvailable ?? null,
          mockupFront: variant.image?.url || undefined,
          sku: variant.sku || undefined,
        };
      });
      const availablePricedVariant = variantNodes.find((item) => item.availableForSale && parseCatalogINR(item.price) > 0);
      const anyPricedVariant = variantNodes.find((item) => parseCatalogINR(item.price) > 0);
      const productPrice = parseCatalogINR((availablePricedVariant || anyPricedVariant)?.price);
      const colors = new Map();
      const sizes = new Set();
      for (const variant of variants) {
        if (variant.color !== 'Default' && !colors.has(variant.color)) {
          colors.set(variant.color, { name: variant.color, hex: resolveShopifyColorHex(variant.color) });
        }
        if (variant.size) sizes.add(variant.size);
      }
      const tags = Array.isArray(node.tags) ? node.tags : [];
      const hasAvailableVariant = variants.some((variant) => variant.available);
      const inStock = typeof node.availableForSale === 'boolean'
        ? node.availableForSale && (variants.length === 0 || hasAvailableVariant)
        : hasAvailableVariant;
      const stockCount = typeof node.totalInventory === 'number'
        ? node.totalInventory
        : variants.some((variant) => typeof variant.quantityAvailable === 'number')
          ? variants.reduce((sum, variant) => sum + (Number.isFinite(variant.quantityAvailable) ? variant.quantityAvailable : 0), 0)
          : undefined;
      const gender = tags.some((tag) => tag.toLowerCase() === 'women') ? 'Women'
        : tags.some((tag) => tag.toLowerCase() === 'men') ? 'Men' : 'Unisex';
      const primaryImage = images[0] || '';
      return {
        id: node.id,
        handle: node.handle,
        shopifyCollections: node.collections,
        onlineStoreUrl: node.onlineStoreUrl || undefined,
        source: 'shopify',
        name: node.title,
        category: inferShopifyCategory(node.productType, tags),
        gender,
        priceINR: productPrice,
        images: { primary: primaryImage, secondary: images[1] || primaryImage, detail: images[2] || images[1] || primaryImage },
        colors: [...colors.values()],
        sizes: [...sizes],
        fabric: tags.find((tag) => ['cotton', 'terry', 'linen'].some((word) => tag.toLowerCase().includes(word))) || undefined,
        description: node.description?.trim() || undefined,
        modelMeasurements: '',
        inStock,
        stockCount,
        isBestSeller: tags.some((tag) => tag.toLowerCase().includes('bestseller')),
        styleTags: tags,
        occasion: tags.filter((tag) => ['party', 'college', 'casual', 'streetwear', 'classy', 'date', 'wedding', 'traditional', 'formal', 'summer'].includes(tag.toLowerCase())),
        variants,
      };
    });
    const result = { configured: true, products: mapped, collections: [...collectionById.values()], error: null, code: null, status: 200 };
    shopifyCatalogCache = result;
    shopifyCatalogCacheAt = now;
    shopifyCatalogCacheDomain = config.storeDomain;
    return result;
  } catch (err) {
    return {
      configured: true,
      products: [],
      collections: [],
      error: err?.message || 'Could not reach Shopify.',
      code: err?.code || 'SHOPIFY_UPSTREAM_UNREACHABLE',
      status: err?.status || 502,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Optional Shopify Admin API Sync (when SHOPIFY_ADMIN_TOKEN is set)  */
/* ------------------------------------------------------------------ */

export function isShopifyAdminConfigured() {
  const domain = normalizeDomain(deploymentEnv('SHOPIFY_STORE_DOMAIN'));
  const adminToken = String(deploymentEnv('SHOPIFY_ADMIN_TOKEN') || '').trim();
  return Boolean(domain && adminToken && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(domain));
}

export function getShopifyAdminConfig() {
  const storeDomain = normalizeDomain(deploymentEnv('SHOPIFY_STORE_DOMAIN'));
  const adminAccessToken = String(deploymentEnv('SHOPIFY_ADMIN_TOKEN') || '').trim();

  if (!storeDomain || !adminAccessToken) {
    throw new ShopifyConfigError(
      `Shopify Admin API is not configured. Set ${scopedEnvName('SHOPIFY_STORE_DOMAIN')} and ${scopedEnvName('SHOPIFY_ADMIN_TOKEN')} on the server.`
    );
  }

  return {
    storeDomain,
    adminAccessToken,
    apiVersion: normalizeApiVersion(deploymentEnv('SHOPIFY_API_VERSION')),
  };
}

export async function shopifyAdminGraphql(query, variables = {}) {
  const config = getShopifyAdminConfig();
  let response;

  try {
    response = await fetch(
      `https://${config.storeDomain}/admin/api/${config.apiVersion}/graphql.json`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Shopify-Access-Token': config.adminAccessToken,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(15_000),
      }
    );
  } catch {
    throw new ShopifyRequestError('Could not reach Shopify Admin API.', 502);
  }

  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  if (!response.ok || json?.errors?.length) {
    const msg =
      json?.errors?.map((e) => e?.message).filter(Boolean).join('; ') ||
      `Shopify Admin API returned HTTP ${response.status}`;
    throw new ShopifyRequestError(msg, response.status || 502);
  }

  return json?.data || null;
}

const FIND_PRODUCT_BY_HANDLE_QUERY = `
  query FindProductByHandle($handle: String!) {
    productByHandle(handle: $handle) {
      id
      handle
      onlineStoreUrl
      variants(first: 100) {
        nodes {
          id
          sku
          selectedOptions {
            name
            value
          }
        }
      }
    }
  }
`;

const PRODUCT_SET_MUTATION = `
  mutation ProductSet($input: ProductSetInput!, $synchronous: Boolean!) {
    productSet(input: $input, synchronous: $synchronous) {
      product {
        id
        handle
        onlineStoreUrl
        variants(first: 100) {
          nodes {
            id
            sku
            selectedOptions {
              name
              value
            }
          }
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const ORDER_CREATE_MUTATION = `
  mutation OrderCreate($order: OrderCreateOrderInput!) {
    orderCreate(order: $order) {
      order {
        id
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

function buildShopifyHandle(product) {
  const base = String(product.name || 'trevori-piece')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const pid = String(product.printroveProductId || product.id || '').replace(/[^a-z0-9]/gi, '');
  return `${base || 'piece'}-${pid}`.slice(0, 72);
}

/**
 * Syncs a normalized Printrove product into Shopify via Admin GraphQL API.
 * Used when SHOPIFY_ADMIN_TOKEN is configured and Printrove's native push is unavailable.
 */
export async function syncPrintroveProductToShopifyAdmin(product) {
  if (!isShopifyAdminConfigured()) {
    return { synced: false, reason: 'SHOPIFY_ADMIN_TOKEN not configured' };
  }

  const handle = buildShopifyHandle(product);
  const existingData = await shopifyAdminGraphql(FIND_PRODUCT_BY_HANDLE_QUERY, { handle });
  const existingId = product.shopifyProductId || existingData?.productByHandle?.id || undefined;

  const variants = Array.isArray(product.variants) ? product.variants.filter((v) => v.available !== false) : [];
  const colors = Array.from(new Set(variants.map((v) => v.color || 'Default')));
  const sizes = Array.from(new Set(variants.map((v) => v.size || 'L')));

  const productOptions = [
    { name: 'Color', values: (colors.length ? colors : ['Default']).map((name) => ({ name })) },
    { name: 'Size', values: (sizes.length ? sizes : ['L']).map((name) => ({ name })) },
  ];

  const shopifyVariants = (variants.length ? variants : [{ color: 'Default', size: 'L', priceINR: product.priceINR, sku: product.id }])
    .slice(0, 100)
    .map((v) => ({
      sku: String(v.sku || `${product.id}-${v.color}-${v.size}`).slice(0, 120),
      price: String((Number(v.priceINR || product.priceINR || 999)).toFixed(2)),
      optionValues: [
        { optionName: 'Color', name: String(v.color || 'Default') },
        { optionName: 'Size', name: String(v.size || 'L') },
      ],
    }));

  const mediaUrls = Array.from(
    new Set(
      [
        product.images?.primary,
        product.images?.secondary,
        ...variants.map((v) => v.mockupFront).filter(Boolean),
      ].filter((u) => typeof u === 'string' && u.startsWith('https://'))
    )
  ).slice(0, 12);

  const input = {
    ...(existingId ? { id: existingId } : {}),
    title: product.name,
    handle,
    descriptionHtml: product.descriptionHtml || `<p>${product.fitDescription || ''}</p>`,
    vendor: 'TREVORI x Printrove',
    productType: product.category || 'Apparel',
    status: 'ACTIVE',
    tags: Array.from(
      new Set([
        'Printrove',
        `printrove-product-${product.printroveProductId || String(product.id).replace(/^printrove-/, '')}`,
        product.category,
        product.gender,
      ].filter(Boolean))
    ),
    productOptions,
    variants: shopifyVariants,
    ...(mediaUrls.length
      ? {
          files: mediaUrls.map((url) => ({
            originalSource: url,
            contentType: 'IMAGE',
          })),
        }
      : {}),
  };

  const data = await shopifyAdminGraphql(PRODUCT_SET_MUTATION, { input, synchronous: true });
  const payload = data?.productSet;
  if (payload?.userErrors?.length) {
    throw new ShopifyRequestError(payload.userErrors.map((e) => e.message).join('; '), 422);
  }

  const returnedNodes = payload?.product?.variants?.nodes || [];
  const variantMap = {};
  for (const node of returnedNodes) {
    if (!node?.id) continue;
    if (node.sku) variantMap[node.sku] = node.id;
    const matchedLocal = variants.find((v) => {
      if (v.sku && node.sku && v.sku === node.sku) return true;
      const optColor = node.selectedOptions?.find((o) => o.name?.toLowerCase() === 'color')?.value;
      const optSize = node.selectedOptions?.find((o) => o.name?.toLowerCase() === 'size')?.value;
      return (
        optColor &&
        optSize &&
        String(v.color || '').toLowerCase() === String(optColor).toLowerCase() &&
        String(v.size || '').toLowerCase() === String(optSize).toLowerCase()
      );
    });
    if (matchedLocal?.templateVariantId || matchedLocal?.id) {
      variantMap[String(matchedLocal.templateVariantId || matchedLocal.id)] = node.id;
    }
  }

  return {
    synced: true,
    shopifyProductId: payload?.product?.id || existingId || null,
    shopifyProductUrl: payload?.product?.onlineStoreUrl || null,
    variantMap,
  };
}

/**
 * Mirrors a paid Trevori order to Shopify Admin API when SHOPIFY_ADMIN_TOKEN is set.
 */
export async function syncOrderToShopifyAdmin(order) {
  if (!isShopifyAdminConfigured()) {
    return { synced: false, reason: 'SHOPIFY_ADMIN_TOKEN not configured' };
  }

  const shipping = order.shippingDetails || {};
  const nameParts = String(shipping.name || order.customerName || 'Trevori Customer')
    .trim()
    .split(/\s+/);
  const firstName = nameParts[0] || 'Trevori';
  const lastName = nameParts.slice(1).join(' ') || 'Customer';

  const lineItems = (Array.isArray(order.items) ? order.items : []).map((item) => ({
    title: `${item.name} (${item.color} / ${item.size})`,
    quantity: Number(item.quantity || 1),
    priceSet: {
      shopMoney: {
        amount: String(Number(item.unitPriceINR || 0).toFixed(2)),
        currencyCode: order.currency || 'INR',
      },
    },
    sku: item.sku || undefined,
    requiresShipping: true,
  }));

  if (lineItems.length === 0) {
    return { synced: false, reason: 'No line items to sync' };
  }

  const orderInput = {
    email: shipping.email || order.customerEmail || undefined,
    phone: shipping.phone || order.customerPhone || undefined,
    financialStatus: 'PAID',
    note: `Trevori Order ${order.id} | Razorpay ${order.razorpayPaymentId || ''}`.trim(),
    tags: ['trevori-checkout', 'printrove'],
    lineItems,
    ...(shipping.address1
      ? {
          shippingAddress: {
            firstName,
            lastName,
            address1: shipping.address1,
            address2: shipping.address2 || undefined,
            city: shipping.city || undefined,
            province: shipping.state || undefined,
            zip: shipping.pincode || undefined,
            countryCode: 'IN',
            phone: shipping.phone || order.customerPhone || undefined,
          },
        }
      : {}),
  };

  const data = await shopifyAdminGraphql(ORDER_CREATE_MUTATION, { order: orderInput });
  const payload = data?.orderCreate;
  if (payload?.userErrors?.length) {
    throw new ShopifyRequestError(payload.userErrors.map((e) => e.message).join('; '), 422);
  }

  return {
    synced: true,
    shopifyOrderId: payload?.order?.id || null,
    shopifyOrderName: payload?.order?.name || null,
  };
}

/* ------------------------------------------------------------------ */
/* Shopify Webhook Verification & Order -> Printrove Mapping          */
/* ------------------------------------------------------------------ */

export function verifyShopifyWebhookHmac(rawBody, hmacHeader) {
  const secret = String(deploymentEnv('SHOPIFY_WEBHOOK_SECRET') || '').trim();
  if (!secret || !rawBody || !hmacHeader) return false;

  const expectedB64 = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('base64');

  const received = String(hmacHeader).trim();
  const expectedBuf = Buffer.from(expectedB64, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Pure mapper converting a Shopify Order payload (webhook or Admin API) into a
 * normalized Trevori order record with exact Printrove vs non-Printrove item split.
 */
export function parseShopifyOrderForPrintrove(shopifyOrder, { printroveRows = [] } = {}) {
  if (!shopifyOrder || typeof shopifyOrder !== 'object') return null;

  const shopifyId = String(shopifyOrder.admin_graphql_api_id || shopifyOrder.id || '').trim();
  const numericShopifyId = String(shopifyOrder.id || shopifyId.split('/').pop() || '').trim();
  const financialStatus = String(
    shopifyOrder.financial_status || shopifyOrder.displayFinancialStatus || ''
  ).toLowerCase();
  const isPaid = financialStatus === 'paid' || financialStatus === 'partially_paid' || financialStatus === 'authorized';
  const isCancelled = Boolean(shopifyOrder.cancelled_at || shopifyOrder.cancelledAt);

  const ship = shopifyOrder.shipping_address || shopifyOrder.shippingAddress || {};
  const customer = shopifyOrder.customer || {};
  const customerName =
    [ship.first_name || ship.firstName, ship.last_name || ship.lastName].filter(Boolean).join(' ') ||
    [customer.first_name || customer.firstName, customer.last_name || customer.lastName].filter(Boolean).join(' ') ||
    ship.name ||
    'Shopify Customer';

  const customerEmail = String(shopifyOrder.email || shopifyOrder.contact_email || customer.email || '').trim();
  const customerPhone = String(ship.phone || shopifyOrder.phone || customer.phone || '').replace(/\s+/g, '');

  const shippingDetails = {
    name: customerName,
    email: customerEmail,
    phone: customerPhone,
    address1: String(ship.address1 || '').trim(),
    address2: String(ship.address2 || '').trim(),
    city: String(ship.city || '').trim(),
    state: String(ship.province || ship.provinceCode || '').trim(),
    pincode: String(ship.zip || '').replace(/\s+/g, '').trim(),
    country: String(ship.country || ship.country_code || 'India').trim(),
  };

  const rawLines = Array.isArray(shopifyOrder.line_items)
    ? shopifyOrder.line_items
    : Array.isArray(shopifyOrder.lineItems?.nodes)
      ? shopifyOrder.lineItems.nodes
      : [];

  const items = [];
  let hasPrintroveItems = false;

  for (const line of rawLines) {
    const sku = String(line.sku || '').trim();
    const shopVarIdNum = line.variant_id ? String(line.variant_id) : '';
    const shopVarGid = line.variant_id ? `gid://shopify/ProductVariant/${line.variant_id}` : line.variant?.id || '';
    const shopProdGid = line.product_id ? `gid://shopify/Product/${line.product_id}` : line.product?.id || '';

    const matchedRow = printroveRows.find((row) => {
      const varMap = row.shopify_variant_map && typeof row.shopify_variant_map === 'object' ? row.shopify_variant_map : {};
      if (shopVarGid && Object.values(varMap).includes(shopVarGid)) return true;
      if (shopVarIdNum && Object.values(varMap).some((v) => String(v).endsWith(`/${shopVarIdNum}`))) return true;
      if (row.shopify_product_id && shopProdGid && (row.shopify_product_id === shopProdGid || String(row.shopify_product_id).endsWith(`/${line.product_id}`))) {
        return true;
      }
      const variants = Array.isArray(row.variants) ? row.variants : [];
      return Boolean(sku && variants.some((v) => v.sku === sku));
    });

    let matchedVariant = null;
    if (matchedRow) {
      const variants = Array.isArray(matchedRow.variants) ? matchedRow.variants : [];
      const varMap = matchedRow.shopify_variant_map || {};
      const mappedKey = Object.entries(varMap).find(
        ([, gid]) => (shopVarGid && gid === shopVarGid) || (shopVarIdNum && String(gid).endsWith(`/${shopVarIdNum}`))
      )?.[0];
      matchedVariant =
        variants.find((v) => mappedKey && (String(v.templateVariantId) === mappedKey || String(v.id) === mappedKey || v.sku === mappedKey)) ||
        variants.find((v) => sku && v.sku === sku) ||
        variants[0] ||
        null;
    }

    const isPrintrove = Boolean(matchedRow || matchedVariant);
    if (isPrintrove) hasPrintroveItems = true;

    const unitPriceINR = Math.round(
      Number(line.price || line.originalUnitPriceSet?.shopMoney?.amount || matchedRow?.price_inr || 0)
    );

    items.push({
      source: isPrintrove ? 'printrove' : 'shopify',
      productId: matchedRow ? matchedRow.id : `shopify-${line.product_id || line.id}`,
      ...(matchedRow?.printrove_product_id ? { printroveProductId: Number(matchedRow.printrove_product_id) } : {}),
      ...(matchedVariant?.templateVariantId || matchedVariant?.id
        ? { templateVariantId: Number(matchedVariant.templateVariantId || matchedVariant.id) }
        : {}),
      ...(shopVarGid ? { shopifyVariantId: shopVarGid } : {}),
      ...(sku || matchedVariant?.sku ? { sku: sku || matchedVariant.sku } : {}),
      name: String(line.title || line.name || matchedRow?.name || 'Item'),
      size: matchedVariant?.size || String(line.variant_title || 'Standard').split('/').pop()?.trim() || 'Standard',
      color: matchedVariant?.color || String(line.variant_title || 'Classic').split('/')[0]?.trim() || 'Classic',
      quantity: Math.max(1, Number(line.quantity || 1)),
      unitPriceINR,
      image: matchedVariant?.mockupFront || matchedRow?.mockup?.front_mockup || undefined,
    });
  }

  const totalINR = Math.round(
    Number(
      shopifyOrder.total_price ||
        shopifyOrder.current_total_price ||
        shopifyOrder.totalPriceSet?.shopMoney?.amount ||
        items.reduce((sum, i) => sum + i.unitPriceINR * i.quantity, 0)
    )
  );

  return {
    id: `ord_shp_${numericShopifyId || Date.now()}`,
    shopifyOrderId: shopifyId || numericShopifyId,
    shopifyOrderName: String(shopifyOrder.name || `#${shopifyOrder.order_number || numericShopifyId}`),
    isPaid,
    isCancelled,
    hasPrintroveItems,
    customerName,
    customerEmail,
    customerPhone,
    shippingDetails,
    shippingAddress: [
      shippingDetails.address1,
      shippingDetails.address2,
      shippingDetails.city,
      shippingDetails.state,
      shippingDetails.pincode,
      shippingDetails.country,
    ]
      .filter(Boolean)
      .join(', '),
    items,
    totalINR,
    currency: String(shopifyOrder.currency || 'INR'),
  };
}

async function persistImportedShopifyOrder(client, parsed, { lockRow = false } = {}) {
  const existing = await client.query(
    `SELECT id FROM orders WHERE id = $1 OR shopify_order_id = $2 LIMIT 1${lockRow ? ' FOR UPDATE' : ''}`,
    [parsed.id, parsed.shopifyOrderId]
  );
  if (existing.rows.length > 0) {
    return { orderId: existing.rows[0].id, inserted: false };
  }

  const orderStatus = parsed.isCancelled ? 'cancelled' : 'pending';
  const submissionStatus = parsed.hasPrintroveItems && !parsed.isCancelled ? 'manual_review' : 'skipped';

  // Hold imported Shopify orders in pending/manual_review without fabricating
  // Razorpay capture evidence (total_paise, payment_status, lifecycle_state, paid_at).
  const inserted = await client.query(
    `INSERT INTO orders (
       id, customer_email, customer_name, customer_phone,
       shipping_address, shipping_details, items, subtotal_inr, discount_inr,
       total_inr, currency, status,
       printrove_submission_status, shopify_order_id, shopify_order_name, shopify_sync_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $8, $9, $10, $11, $12, $13, 'synced')
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [
      parsed.id,
      parsed.customerEmail || null,
      parsed.customerName,
      parsed.customerPhone || null,
      parsed.shippingAddress,
      JSON.stringify(parsed.shippingDetails),
      JSON.stringify(parsed.items),
      parsed.totalINR,
      parsed.currency,
      orderStatus,
      submissionStatus,
      parsed.shopifyOrderId,
      parsed.shopifyOrderName,
    ]
  );

  return { orderId: inserted.rows[0]?.id || parsed.id, inserted: inserted.rows.length > 0 };
}

export async function ingestShopifyOrderWebhook({
  rawBody,
  hmacHeader,
  webhookId,
  payload,
  poolImpl = null,
  isDatabaseConfiguredImpl = isDatabaseConfigured,
  assertSchemaReadyImpl = assertPaymentSchemaReady,
} = {}) {
  const secretConfigured = Boolean(String(deploymentEnv('SHOPIFY_WEBHOOK_SECRET') || '').trim());
  if (!secretConfigured) {
    throw new ShopifyConfigError(`${scopedEnvName('SHOPIFY_WEBHOOK_SECRET')} is not configured on the server.`);
  }
  if (!verifyShopifyWebhookHmac(rawBody, hmacHeader)) {
    throw new ShopifyRequestError('Invalid Shopify webhook HMAC signature.', 401);
  }
  if (!isDatabaseConfiguredImpl()) {
    throw new ShopifyRequestError('Database must be configured to ingest Shopify orders.', 503);
  }

  const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  let orderJson;
  try {
    orderJson = payload || (typeof rawText === 'string' && rawText ? JSON.parse(rawText) : {});
  } catch {
    throw new ShopifyRequestError('Invalid Shopify webhook JSON payload.', 400);
  }

  const pool = poolImpl || getPool();
  await assertSchemaReadyImpl(pool, { catalog: true });

  const eventKey = webhookId ? `shopify:${webhookId}` : `shopify:${orderJson.id}:${orderJson.updated_at || ''}`;
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;

    const dedup = await client.query(
      `INSERT INTO webhook_events (id, provider, event_type, payload)
       VALUES ($1, 'shopify', 'orders/paid', $2)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [eventKey, JSON.stringify(orderJson)]
    );
    if (dedup.rows.length === 0) {
      await client.query('COMMIT');
      transactionOpen = false;
      return {
        accepted: true,
        duplicate: true,
        orderId: null,
        shouldSubmitToPrintrove: false,
        manualReviewRequired: false,
      };
    }

    const { rows: printroveRows } = await client.query(
      `SELECT id, printrove_product_id, name, price_inr, mockup, variants, shopify_product_id, shopify_variant_map
       FROM printrove_products WHERE is_active = true`
    );

    const parsed = parseShopifyOrderForPrintrove(orderJson, { printroveRows });
    if (!parsed) {
      await client.query('COMMIT');
      transactionOpen = false;
      return {
        accepted: true,
        duplicate: false,
        orderId: null,
        shouldSubmitToPrintrove: false,
        manualReviewRequired: false,
      };
    }

    const persisted = await persistImportedShopifyOrder(client, parsed, { lockRow: true });
    await client.query('COMMIT');
    transactionOpen = false;

    return {
      accepted: true,
      duplicate: false,
      orderId: persisted.orderId,
      shopifyOrderName: parsed.shopifyOrderName,
      shouldSubmitToPrintrove: false,
      manualReviewRequired: Boolean(parsed.hasPrintroveItems && !parsed.isCancelled),
    };
  } catch (err) {
    if (transactionOpen) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    client.release();
  }
}

const RECENT_PAID_ORDERS_QUERY = `
  query RecentPaidOrders($first: Int!) {
    orders(first: $first, sortKey: CREATED_AT, reverse: true, query: "financial_status:paid") {
      nodes {
        id
        name
        email
        phone
        displayFinancialStatus
        cancelledAt
        createdAt
        totalPriceSet {
          shopMoney {
            amount
            currencyCode
          }
        }
        shippingAddress {
          firstName
          lastName
          address1
          address2
          city
          province
          provinceCode
          zip
          country
          phone
        }
        lineItems(first: 50) {
          nodes {
            id
            title
            name
            sku
            quantity
            variant {
              id
            }
            product {
              id
            }
            originalUnitPriceSet {
              shopMoney {
                amount
              }
            }
          }
        }
      }
    }
  }
`;

export async function pollShopifyPaidOrdersIntoDb(
  limit = 20,
  {
    poolImpl = null,
    isShopifyAdminConfiguredImpl = isShopifyAdminConfigured,
    isDatabaseConfiguredImpl = isDatabaseConfigured,
    assertSchemaReadyImpl = assertPaymentSchemaReady,
    shopifyAdminGraphqlImpl = shopifyAdminGraphql,
  } = {}
) {
  if (!isShopifyAdminConfiguredImpl() || !isDatabaseConfiguredImpl()) {
    return { polled: 0, ingested: 0, heldForReview: 0, orderIdsToSubmit: [] };
  }

  const pool = poolImpl || getPool();
  await assertSchemaReadyImpl(pool, { catalog: true });

  const data = await shopifyAdminGraphqlImpl(RECENT_PAID_ORDERS_QUERY, { first: Math.min(50, Math.max(1, limit)) });
  const nodes = data?.orders?.nodes || [];
  const { rows: printroveRows } = await pool.query(
    `SELECT id, printrove_product_id, name, price_inr, mockup, variants, shopify_product_id, shopify_variant_map
     FROM printrove_products WHERE is_active = true`
  );

  let ingested = 0;
  let heldForReview = 0;

  for (const node of nodes) {
    const parsed = parseShopifyOrderForPrintrove(node, { printroveRows });
    if (!parsed || !parsed.hasPrintroveItems) continue;

    const persisted = await persistImportedShopifyOrder(pool, parsed);
    if (persisted.inserted) ingested += 1;
    if (!parsed.isCancelled) heldForReview += 1;
  }

  return { polled: nodes.length, ingested, heldForReview, orderIdsToSubmit: [] };
}
