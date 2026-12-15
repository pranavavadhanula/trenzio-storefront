import { Product } from '../types';
import { isCustomerReadyShopifyProduct } from './productCatalog.mjs';

const SHOPIFY_PROXY_PATH = '/api/shopify/graphql';
const SHOPIFY_CHECKOUT_PATH = '/api/shopify/checkout';

export type ShopifyCheckoutItem = {
  variantId: string;
  quantity: number;
};

type ShopifyGraphQLResponse<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

/**
 * Executes a Storefront API GraphQL query through our server-side proxy.
 *
 * The browser never receives a Shopify access token. If the server is not
 * configured, the proxy returns a safe 503 and this function returns null so
 * the UI can show its empty state instead of crashing.
 */
export async function shopifyFetch<T>(query: string, variables: Record<string, any> = {}): Promise<T | null> {
  try {
    const response = await fetch(SHOPIFY_PROXY_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const message =
        (payload as { error?: string } | null)?.error ||
        (payload as { errors?: Array<{ message?: string }> } | null)?.errors?.[0]?.message ||
        `Shopify request failed (${response.status}).`;
      console.warn('[Shopify API]', message);
      return null;
    }

    const json: ShopifyGraphQLResponse<T> = await response.json();
    if (json.errors && json.errors.length > 0) {
      console.warn('[Shopify API] GraphQL errors:', json.errors.map((error) => error.message).filter(Boolean));
      return null;
    }

    return json.data || null;
  } catch (error) {
    console.warn('[Shopify API] Could not reach the Shopify proxy.', error);
    return null;
  }
}

const COLOR_HEX_LOOKUP: Record<string, string> = {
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

function resolveColorHex(name: string): string {
  const key = name.trim().toLowerCase();
  if (COLOR_HEX_LOOKUP[key]) return COLOR_HEX_LOOKUP[key];
  for (const [candidate, hex] of Object.entries(COLOR_HEX_LOOKUP)) {
    if (key.includes(candidate)) return hex;
  }
  return '#706B64';
}

function inferCategory(productType: string, tags: string[]): Product['category'] {
  const raw = `${productType || ''} ${(tags || []).join(' ')}`.toLowerCase();
  if (raw.includes('oversized')) return 'Oversized Tees';
  if (raw.includes('hoodie')) return 'Hoodies';
  if (raw.includes('sweatshirt') || raw.includes('fleece') || raw.includes('knit')) return 'Sweatshirts';
  if (raw.includes('pant') || raw.includes('cargo') || raw.includes('trouser') || raw.includes('denim')) return 'Pants';
  if (raw.includes('jacket') || raw.includes('outerwear') || raw.includes('coat')) return 'Jackets';
  if (raw.includes('traditional') || raw.includes('kurta') || raw.includes('bandhgala') || raw.includes('lehenga') || raw.includes('saree')) return 'Traditional';
  if (raw.includes('footwear') || raw.includes('shoe') || raw.includes('sneaker')) return 'Footwear';
  if (raw.includes('accessor') || raw.includes('bag') || raw.includes('cap') || raw.includes('mug') || raw.includes('bottle')) return 'Accessories';
  return (productType as Product['category']) || 'T-Shirts';
}

/**
 * Fetches products from Shopify Storefront API
 */
export async function fetchShopifyProducts(): Promise<Product[]> {
  const query = `
    query GetProducts($first: Int!) {
      products(first: $first) {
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
            variants(first: 50) {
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

  try {
    const res = await shopifyFetch<{
      products: {
        edges: Array<{
          node: {
            id: string;
            handle?: string;
            title: string;
            description: string;
            productType: string;
            tags: string[];
            availableForSale?: boolean;
            totalInventory?: number | null;
            onlineStoreUrl?: string | null;
            variants: {
              edges: Array<{
                node: {
                  id: string;
                  title: string;
                  sku?: string | null;
                  price: { amount: string; currencyCode: string };
                  availableForSale: boolean;
                  quantityAvailable?: number | null;
                  image?: { url: string } | null;
                  selectedOptions: Array<{ name: string; value: string }>;
                };
              }>;
            };
            images: {
              edges: Array<{ node: { url: string; altText: string | null } }>;
            };
          };
        }>;
      };
    }>(query, { first: 50 });

    if (!res || !res.products || !res.products.edges.length) {
      return [];
    }

    const liveProducts = res.products.edges.map(({ node }) => {
      const variantNodes = node.variants.edges.map((e) => e.node);
      const firstAvailable = variantNodes.find((v) =>
        v.availableForSale && v.price.currencyCode === 'INR' && Number(v.price.amount) > 0
      ) || variantNodes.find((v) => v.price.currencyCode === 'INR' && Number(v.price.amount) > 0);
      const rawPrice = firstAvailable ? Number(firstAvailable.price.amount) : 0;
      const images = node.images.edges.map((e) => e.node.url).filter(Boolean);

      const colorMap = new Map<string, { name: string; hex: string }>();
      const sizeSet = new Set<string>();

      const mappedVariants = variantNodes.map((v) => {
        const colorOpt = v.selectedOptions.find((o) =>
          ['color', 'colour', 'shade', 'finish'].includes(o.name.toLowerCase())
        );
        const sizeOpt = v.selectedOptions.find((o) =>
          ['size', 'fit'].includes(o.name.toLowerCase())
        );
        const colorName = colorOpt?.value?.trim() || 'Default';
        const sizeName = sizeOpt?.value?.trim() || (v.title !== 'Default Title' ? v.title : 'Free Size');

        if (colorName && colorName !== 'Default' && !colorMap.has(colorName)) {
          colorMap.set(colorName, { name: colorName, hex: resolveColorHex(colorName) });
        }
        if (sizeName) {
          sizeSet.add(sizeName);
        }

        return {
          id: v.id,
          color: colorName,
          size: sizeName,
          priceINR: v.price.currencyCode === 'INR' && Number(v.price.amount) > 0
            ? Number(v.price.amount)
            : 0,
          available: v.availableForSale,
          quantityAvailable: v.quantityAvailable ?? null,
          mockupFront: v.image?.url || undefined,
          sku: v.sku || undefined,
        };
      });

      const hasAvailableVariant = mappedVariants.some((v) => v.available);
      const isInStock =
        typeof node.availableForSale === 'boolean'
          ? node.availableForSale && (mappedVariants.length === 0 || hasAvailableVariant)
          : hasAvailableVariant;

      const computedStockCount =
        typeof node.totalInventory === 'number'
          ? node.totalInventory
          : mappedVariants.reduce((sum, v) => sum + (typeof v.quantityAvailable === 'number' ? v.quantityAvailable : 0), 0) || undefined;

      const gender: 'Men' | 'Women' | 'Unisex' = node.tags.some((t) => t.toLowerCase() === 'women')
        ? 'Women'
        : node.tags.some((t) => t.toLowerCase() === 'men')
        ? 'Men'
        : 'Unisex';

      const primaryImage = images[0] || '';

      return {
        id: node.id,
        handle: node.handle,
        onlineStoreUrl: node.onlineStoreUrl || undefined,
        source: 'shopify' as const,
        name: node.title,
        category: inferCategory(node.productType, node.tags),
        gender,
        priceINR: rawPrice > 0 ? rawPrice : 0,
        images: {
          primary: primaryImage,
          secondary: images[1] || primaryImage,
          detail: images[2] || images[1] || primaryImage,
        },
        colors: Array.from(colorMap.values()),
        sizes: Array.from(sizeSet),
        fabric: node.tags.find((t) => t.toLowerCase().includes('cotton') || t.toLowerCase().includes('terry') || t.toLowerCase().includes('linen')) || '',
        fitDescription: node.description || '',
        modelMeasurements: '',
        inStock: isInStock,
        stockCount: computedStockCount,
        isNewArrival: true,
        isBestSeller: node.tags.some((t) => t.toLowerCase().includes('bestseller')),
        styleTags: node.tags,
        occasion: node.tags.filter((t) =>
          ['party', 'college', 'casual', 'streetwear', 'classy', 'date', 'wedding', 'traditional', 'formal', 'summer'].includes(
            t.toLowerCase()
          )
        ),
        variants: mappedVariants,
      };
    });

    // Return ONLY live products connected from Shopify — zero mock/demo items
    return liveProducts.filter(isCustomerReadyShopifyProduct);
  } catch {
    return [];
  }
}

/**
 * Creates a Shopify checkout session through the server.
 *
 * Cart creation needs the Storefront token, so it runs on the server. The
 * browser receives only the final hosted checkout URL.
 */
export async function createShopifyCheckout(
  lineItems: ShopifyCheckoutItem[],
  countryCode: string = 'IN',
  discountCode?: string
): Promise<string> {
  if (!lineItems.length) {
    throw new Error('Your shopping bag is empty.');
  }

  const response = await fetch(SHOPIFY_CHECKOUT_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lineItems, countryCode, discountCode }),
  });

  const data = (await response.json().catch(() => ({}))) as { checkoutUrl?: string; error?: string };

  if (!response.ok || typeof data.checkoutUrl !== 'string') {
    throw new Error(data.error || 'Could not start Shopify checkout. Please try again.');
  }

  return data.checkoutUrl;
}

// -------------------------------------------------------------
// REAL SHOPIFY CUSTOMER ACCOUNT API INTEGRATION
// -------------------------------------------------------------

export interface ShopifyCustomerAddress {
  id: string;
  address1: string;
  address2?: string;
  city: string;
  province?: string;
  country: string;
  zip: string;
  isDefault?: boolean;
}

export interface ShopifyCustomerOrder {
  id: string;
  orderNumber: string;
  processedAt: string;
  financialStatus: string;
  fulfillmentStatus: string;
  totalPrice: {
    amount: string;
    currencyCode: string;
  };
  lineItems: Array<{
    title: string;
    quantity: number;
    variant?: {
      title: string;
      image?: { url: string };
      price: { amount: string; currencyCode: string };
    };
  }>;
}

export interface ShopifyCustomerData {
  id: string;
  firstName: string;
  lastName: string;
  displayName: string;
  email: string;
  phone?: string;
  defaultAddress?: ShopifyCustomerAddress;
  addresses?: ShopifyCustomerAddress[];
  orders?: ShopifyCustomerOrder[];
}

/**
 * Creates customer access token using Shopify Storefront API
 */
export async function shopifyCustomerAccessTokenCreate(
  email: string,
  password: string
): Promise<{ accessToken?: string; expiresAt?: string; errors?: string[] }> {
  const query = `
    mutation customerAccessTokenCreate($input: CustomerAccessTokenCreateInput!) {
      customerAccessTokenCreate(input: $input) {
        customerAccessToken {
          accessToken
          expiresAt
        }
        customerUserErrors {
          code
          field
          message
        }
      }
    }
  `;

  try {
    const res = await shopifyFetch<{
      customerAccessTokenCreate: {
        customerAccessToken: { accessToken: string; expiresAt: string } | null;
        customerUserErrors: Array<{ code: string; message: string }>;
      };
    }>(query, { input: { email, password } });

    if (res?.customerAccessTokenCreate?.customerAccessToken) {
      return {
        accessToken: res.customerAccessTokenCreate.customerAccessToken.accessToken,
        expiresAt: res.customerAccessTokenCreate.customerAccessToken.expiresAt,
      };
    }

    if (res?.customerAccessTokenCreate?.customerUserErrors?.length) {
      return {
        errors: res.customerAccessTokenCreate.customerUserErrors.map(e => e.message),
      };
    }
  } catch (err) {
    console.warn('[Shopify Customer API] customerAccessTokenCreate error:', err);
  }

  return {
    errors: ['Shopify customer accounts are unavailable. Please try again later.'],
  };
}

/**
 * Fetches real customer profile, addresses, and order history
 */
export async function shopifyFetchCustomer(
  accessToken: string
): Promise<ShopifyCustomerData | null> {
  const query = `
    query getCustomer($customerAccessToken: String!) {
      customer(customerAccessToken: $customerAccessToken) {
        id
        firstName
        lastName
        displayName
        email
        phone
        defaultAddress {
          id
          address1
          address2
          city
          province
          country
          zip
        }
        addresses(first: 5) {
          edges {
            node {
              id
              address1
              address2
              city
              province
              country
              zip
            }
          }
        }
        orders(first: 10, sortKey: PROCESSED_AT, reverse: true) {
          edges {
            node {
              id
              orderNumber
              processedAt
              financialStatus
              fulfillmentStatus
              totalPrice {
                amount
                currencyCode
              }
              lineItems(first: 5) {
                edges {
                  node {
                    title
                    quantity
                    variant {
                      title
                      image {
                        url
                      }
                      price {
                        amount
                        currencyCode
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  try {
    const res = await shopifyFetch<{
      customer: {
        id: string;
        firstName: string;
        lastName: string;
        displayName: string;
        email: string;
        phone?: string;
        defaultAddress?: ShopifyCustomerAddress;
        addresses: { edges: Array<{ node: ShopifyCustomerAddress }> };
        orders: {
          edges: Array<{
            node: {
              id: string;
              orderNumber: string;
              processedAt: string;
              financialStatus: string;
              fulfillmentStatus: string;
              totalPrice: { amount: string; currencyCode: string };
              lineItems: {
                edges: Array<{
                  node: {
                    title: string;
                    quantity: number;
                    variant?: {
                      title: string;
                      image?: { url: string };
                      price: { amount: string; currencyCode: string };
                    };
                  };
                }>;
              };
            };
          }>;
        };
      };
    }>(query, { customerAccessToken: accessToken });

    if (res?.customer) {
      const c = res.customer;
      return {
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        displayName: c.displayName,
        email: c.email,
        phone: c.phone,
        defaultAddress: c.defaultAddress,
        addresses: c.addresses?.edges.map(e => e.node) || [],
        orders: c.orders?.edges.map(e => ({
          id: e.node.id,
          orderNumber: e.node.orderNumber,
          processedAt: e.node.processedAt,
          financialStatus: e.node.financialStatus,
          fulfillmentStatus: e.node.fulfillmentStatus,
          totalPrice: e.node.totalPrice,
          lineItems: e.node.lineItems.edges.map(item => item.node),
        })) || [],
      };
    }
  } catch (err) {
    console.warn('[Shopify Customer API] fetchCustomer error:', err);
  }

  return null;
}
