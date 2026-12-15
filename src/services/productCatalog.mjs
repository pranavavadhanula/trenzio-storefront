export function getProductRoutePath(product) {
  if (!product || typeof product !== 'object') return '';
  const key = product.source === 'shopify'
    ? String(product.handle || '').trim()
    : String(product.handle || product.id || '').trim();
  return key ? `/products/${encodeURIComponent(key)}` : '';
}

export function resolveProductByRoute(products, routeValue) {
  let key = String(routeValue || '');
  try { key = decodeURIComponent(key); } catch { /* Keep the original route value. */ }
  return (Array.isArray(products) ? products : [])
    .find((product) => product && (
      product.source === 'shopify'
        ? product.handle === key
        : product.handle === key || product.id === key
    ));
}

export function getCatalogRenderState(isLoading, products) {
  if (Array.isArray(products) && products.length > 0) return 'ready';
  return isLoading ? 'loading' : 'empty';
}

export function createSingleFlight() {
  let pending = null;
  return (task) => {
    if (pending) return pending;
    const request = Promise.resolve().then(task);
    const tracked = request.finally(() => {
      if (pending === tracked) pending = null;
    });
    pending = tracked;
    return tracked;
  };
}

export function isCustomerReadyShopifyProduct(product) {
  if (!product || typeof product !== 'object' || product.source !== 'shopify') return false;
  if (!String(product.id || '').trim() || !String(product.handle || '').trim() || !String(product.name || '').trim()) return false;
  if (typeof product.priceINR !== 'number' || !Number.isFinite(product.priceINR) || product.priceINR <= 0) return false;
  if (product.inStock !== true) return false;

  const primaryImage = String(product.images?.primary || '').trim();
  try {
    if (new URL(primaryImage).protocol !== 'https:') return false;
  } catch {
    return false;
  }

  if (!Array.isArray(product.variants) || product.variants.length === 0) return false;
  const sizes = new Set(Array.isArray(product.sizes) ? product.sizes.map((size) => String(size).trim()).filter(Boolean) : []);
  if (sizes.size === 0) return false;

  const completeVariants = product.variants.every((variant) =>
    variant &&
    typeof variant.id === 'string' && variant.id.trim() !== '' &&
    typeof variant.size === 'string' && variant.size.trim() !== '' && sizes.has(variant.size.trim()) &&
    typeof variant.priceINR === 'number' && Number.isFinite(variant.priceINR) && variant.priceINR > 0 &&
    typeof variant.available === 'boolean'
  );

  return completeVariants && product.variants.some((variant) => variant.available === true);
}
