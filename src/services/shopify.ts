import { Product } from '../types';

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
            title
            description
            productType
            tags
            variants(first: 20) {
              edges {
                node {
                  id
                  title
                  price {
                    amount
                    currencyCode
                  }
                  availableForSale
                  selectedOptions {
                    name
                    value
                  }
                }
              }
            }
            images(first: 5) {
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
            title: string;
            description: string;
            productType: string;
            tags: string[];
            variants: {
              edges: Array<{
                node: {
                  id: string;
                  title: string;
                  price: { amount: string; currencyCode: string };
                  availableForSale: boolean;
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
    }>(query, { first: 30 });

    if (!res || !res.products || !res.products.edges.length) {
      return [];
    }

    const liveProducts = res.products.edges.map(({ node }) => {
      const firstVariant = node.variants.edges[0]?.node;
      const price = firstVariant ? parseFloat(firstVariant.price.amount) : 1499;
      const images = node.images.edges.map(e => e.node.url);

      return {
        id: node.id,
        name: node.title,
        category: (node.productType as any) || 'Oversized Tees',
        gender: (node.tags.includes('Women') ? 'Women' : node.tags.includes('Men') ? 'Men' : 'Unisex') as 'Men' | 'Women' | 'Unisex',
        priceINR: price > 0 ? price : 1499,
        images: {
          primary: images[0] || '/images/products/black.png',
          secondary: images[1] || images[0] || '/images/products/ash-grey.png',
          detail: images[2] || images[0] || '/images/products/beige.png',
        },
        colors: [
          { name: 'Obsidian Black', hex: '#171717' },
          { name: 'Warm Taupe', hex: '#B9AA96' },
          { name: 'Ecru Ivory', hex: '#F4F1EA' },
        ],
        sizes: ['S', 'M', 'L', 'XL'],
        fabric: '100% Bio-Washed Combed Cotton • Luxury French Terry Cotton',
        fitDescription: node.description || 'Architectural oversized streetwear drape with reinforced collar.',
        modelMeasurements: "Model is 6'1\" wearing size L.",
        inStock: true,
        stockCount: 25,
        isNewArrival: true,
        isBestSeller: true,
        variants: node.variants.edges.map(v => ({
          id: v.node.id,
          color: v.node.selectedOptions.find(o => o.name.toLowerCase() === 'color')?.value || 'Default',
          size: v.node.selectedOptions.find(o => o.name.toLowerCase() === 'size')?.value || 'M',
          priceINR: parseFloat(v.node.price.amount) > 0 ? parseFloat(v.node.price.amount) : 1499,
          available: v.node.availableForSale,
        })),
      };
    });

    // Return ONLY live products connected from Shopify — zero mock/demo items
    return liveProducts;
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
