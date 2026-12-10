import { Product } from '../types';

export interface PrintroveSyncResponse {
  status: string;
  syncedAt?: string;
  productsCount: number;
  designsCount: number;
  products: Product[];
  designs?: any[];
  stats?: {
    totalImported: number;
    publishedCount: number;
    draftCount: number;
    needsAttentionCount: number;
    newProductsCount: number;
    updatedProductsCount: number;
    unavailableProductsCount: number;
    archivedProductsCount: number;
    designsCount: number;
  };
  shopifySync?: {
    status: string;
    mode?: string;
    reason?: string;
    results?: any[];
  } | null;
  orderSync?: {
    synced: number;
    retried: number;
    errors?: number;
  } | null;
}

export interface PrintrovePincodeResult {
  pincode: string;
  city: string;
  state: string;
  country: string;
}

export interface PrintroveCourierOption {
  id: number;
  name: string;
  cost: number;
  estimatedDeliveryDays: number;
  surface?: boolean;
  cod?: boolean;
}

/**
 * Fetches synced products created in Printrove
 */
export async function fetchPrintroveProducts(): Promise<Product[]> {
  try {
    const response = await fetch('/api/printrove/products', {
      headers: {
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      console.warn(`[Printrove Service] HTTP Error ${response.status}`);
      return [];
    }

    const data = await response.json();
    return Array.isArray(data.products) ? data.products : [];
  } catch (error) {
    console.warn('[Printrove Service] Could not reach Printrove endpoint:', error);
    return [];
  }
}

/**
 * Triggers an immediate fresh sync from Printrove API
 */
export async function syncPrintroveCatalog(): Promise<PrintroveSyncResponse | null> {
  try {
    const response = await fetch('/api/printrove/sync', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      return null;
    }

    const data: PrintroveSyncResponse = await response.json();
    return data;
  } catch (error) {
    console.error('[Printrove Service] Sync failed:', error);
    return null;
  }
}

/**
 * Resolves city and state from a 6-digit Indian PIN code via Printrove
 */
export async function lookupPrintrovePincode(pincode: string): Promise<PrintrovePincodeResult | null> {
  const clean = pincode.replace(/\D/g, '').slice(0, 6);
  if (clean.length !== 6) return null;

  try {
    const response = await fetch(`/api/printrove/pincode/${encodeURIComponent(clean)}`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Checks courier serviceability & estimated delivery days via Printrove
 */
export async function checkPrintroveServiceability(params: {
  pincode: string;
  country?: string;
  weightGrams?: number;
}): Promise<PrintroveCourierOption[]> {
  const clean = params.pincode.replace(/\D/g, '').slice(0, 6);
  if (clean.length !== 6) return [];

  try {
    const qs = new URLSearchParams({
      country: params.country || 'India',
      pincode: clean,
      weight: String(params.weightGrams || 350),
      cod: 'false',
    });
    const response = await fetch(`/api/printrove/serviceability?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data?.couriers) ? data.couriers : [];
  } catch {
    return [];
  }
}
