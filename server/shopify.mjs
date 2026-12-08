/**
 * Server-side Shopify Storefront API client.
 *
 * The Storefront access token is read only from the server environment. It is
 * never bundled into the browser and is never returned in an API response.
 */

const DEFAULT_API_VERSION = '2026-10';
const MAX_LINE_ITEMS = 100;
const MAX_QUANTITY_PER_LINE = 99;

export class ShopifyConfigError extends Error {
  constructor(
    message = 'Shopify is not configured. Set SHOPIFY_STORE_DOMAIN and SHOPIFY_STOREFRONT_TOKEN on the server.'
  ) {
    super(message);
    this.name = 'ShopifyConfigError';
    this.status = 503;
  }
}

export class ShopifyRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ShopifyRequestError';
    this.status = status;
  }
}

function normalizeDomain(value) {
  return String(value || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

function normalizeApiVersion(value) {
  const version = String(value || '').trim();
  return /^\d{4}-\d{2}$/.test(version) ? version : DEFAULT_API_VERSION;
}

/**
 * Reads the Shopify configuration once so every caller gets the same
 * fail-closed behaviour. Missing values throw a 503, never a silent fallback.
 */
export function getShopifyConfig() {
  const storeDomain = normalizeDomain(process.env.SHOPIFY_STORE_DOMAIN);
  const storefrontAccessToken = String(process.env.SHOPIFY_STOREFRONT_TOKEN || '').trim();

  if (!storeDomain || !storefrontAccessToken) {
    throw new ShopifyConfigError();
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(storeDomain)) {
    throw new ShopifyConfigError(
      'SHOPIFY_STORE_DOMAIN is invalid. Use the store hostname, for example your-store.myshopify.com.'
    );
  }

  return {
    storeDomain,
    storefrontAccessToken,
    apiVersion: normalizeApiVersion(process.env.SHOPIFY_API_VERSION),
  };
}

async function requestShopify(config, query, variables) {
  let response;

  try {
    response = await fetch(`https://${config.storeDomain}/api/${config.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Shopify-Storefront-Access-Token': config.storefrontAccessToken,
      },
      body: JSON.stringify({ query, variables: variables || {} }),
    });
  } catch {
    // Do not include the original error: it can contain request details.
    throw new ShopifyRequestError('Could not reach Shopify. Please try again shortly.', 502);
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
export async function shopifyGraphql(query, variables = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new ShopifyRequestError('Missing GraphQL query.');
  }

  return requestShopify(getShopifyConfig(), query, variables);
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
export async function createShopifyCheckoutUrl(lineItems, { countryCode = 'IN', discountCode } = {}) {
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
    const upstream = await requestShopify(config, CART_CREATE_MUTATION, { input });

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
