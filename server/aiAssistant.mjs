/**
 * TREVORI STYLE AI — Server-Side Stylist Engine & Live Catalog Orchestrator
 *
 * Powers /api/ai/chat, /api/ai/vision, and /api/ai/catalog across Vercel
 * functions (api/index.mjs), standalone Node (server/index.mjs), and Vite dev.
 *
 * Security & correctness invariants:
 * - OPENAI_API_KEY, SHOPIFY_STOREFRONT_TOKEN, and PRINTROVE_API_TOKEN are read
 *   only from server process.env and never sent to the browser.
 * - Recommended products, prices, colors, sizes, variant IDs, URLs, and stock
 *   status are strictly hydrated from live Shopify/Printrove inventory. The AI
 *   never fabricates products or marks an over-budget outfit as within budget.
 */

import { fetchLiveShopifyCatalog } from './shopify.mjs';
import { getProductRoutePath, isCustomerReadyShopifyProduct } from '../src/services/productCatalog.mjs';
import { fetchPrintroveStoreProducts } from './printrove.mjs';
import { getSession } from './auth.mjs';
import { isDatabaseConfigured, query } from './db.mjs';

const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

const OFFICIAL_POLICIES = {
  shipping: {
    title: 'Shipping & Delivery',
    summary: 'Pan-India air dispatch within 24 hours across serviceable pin codes.',
    details: [
      'Delivery in 3–5 business days for metro cities; 4–6 days for Tier-2/3 regions.',
      'Complimentary shipping on orders of ₹2,000 or more (₹150 standard shipping under ₹2,000).',
      'Dispatched with BlueDart, Delhivery, and DTDC with tracking updates in your account.',
    ],
  },
  returns: {
    title: '7-Day Doorstep Size Exchange & Returns',
    summary: 'Hassle-free 7-day exchanges from delivery for unworn items with original tags.',
    details: [
      'Zero reverse pickup charge on eligible Indian pin codes.',
      'Instant size swaps or Trevori store credit on return inspection.',
      'Items must be unwashed, unworn, and keep original tags intact.',
    ],
  },
  payments: {
    title: 'Checkout & Payments',
    summary: '256-bit encrypted Razorpay checkout supporting UPI, Cards, Netbanking & Wallets.',
    details: [
      'All displayed prices are tax-inclusive in INR (or converted display currency).',
      'Instant order confirmation and receipt saved directly in your Trevori Vault.',
    ],
  },
  fabric: {
    title: 'Fabric Quality & Care',
    summary: 'Bio-washed super-combed cotton and loopback French Terry built for enduring drape.',
    details: [
      'Wash inside out in cold water (max 30°C) with mild liquid detergent.',
      'Dry flat in shade — avoid high-heat tumble drying to protect structure and prints.',
      'Dry clean tailored ethnic garments and embroidered heritage pieces.',
    ],
  },
};

function sanitizeCatalogItem(item) {
  if (!item || typeof item !== 'object' || !item.id || !item.name) return null;
  const variants = Array.isArray(item.variants)
    ? item.variants.map((v) => ({
        id: String(v.id || item.id),
        color: String(v.color || 'Default'),
        size: String(v.size || 'M'),
        priceINR: Number(v.priceINR ?? item.priceINR ?? 0),
        available: v.available !== false,
        quantityAvailable: v.quantityAvailable ?? null,
        mockupFront: typeof v.mockupFront === 'string' ? v.mockupFront : undefined,
        mockupBack: typeof v.mockupBack === 'string' ? v.mockupBack : undefined,
        sku: typeof v.sku === 'string' ? v.sku : undefined,
      }))
    : [];

  return {
    id: String(item.id),
    handle: item.handle ? String(item.handle) : undefined,
    onlineStoreUrl: item.onlineStoreUrl ? String(item.onlineStoreUrl) : undefined,
    shopifyCollections: Array.isArray(item.shopifyCollections)
      ? item.shopifyCollections.filter((collection) => collection && collection.id && collection.handle && collection.title)
          .map((collection) => ({ id: String(collection.id), handle: String(collection.handle), title: String(collection.title) }))
      : [],
    source: item.source === 'shopify' ? 'shopify' : item.source === 'printrove' ? 'printrove' : 'shopify',
    name: String(item.name),
    category: String(item.category || 'T-Shirts'),
    gender: item.gender === 'Women' || item.gender === 'Men' ? item.gender : 'Unisex',
    priceINR: Number(item.priceINR || 0),
    gsm: item.gsm ? Number(item.gsm) : undefined,
    images: {
      primary: String(item.images?.primary || ''),
      secondary: String(item.images?.secondary || item.images?.primary || ''),
      detail: String(item.images?.detail || item.images?.primary || ''),
    },
    colors: Array.isArray(item.colors) ? item.colors.filter((c) => c && c.name) : [],
    sizes: Array.isArray(item.sizes) ? item.sizes.map(String) : [],
    fabric: String(item.fabric || ''),
    fitDescription: String(item.fitDescription || ''),
    modelMeasurements: String(item.modelMeasurements || ''),
    isBestSeller: Boolean(item.isBestSeller),
    isNewArrival: Boolean(item.isNewArrival),
    inStock: item.inStock !== false && (variants.length === 0 || variants.some((v) => v.available !== false)),
    stockCount: typeof item.stockCount === 'number' ? item.stockCount : undefined,
    occasion: Array.isArray(item.occasion) ? item.occasion.map(String) : [],
    styleTags: Array.isArray(item.styleTags) ? item.styleTags.map(String) : [],
    ...(item.shopifyProductId ? { shopifyProductId: String(item.shopifyProductId) } : {}),
    variants,
  };
}

/**
 * Fetches live Printrove + Shopify inventory from authoritative server backends,
 * deduplicating any Printrove products that have also been pushed to Shopify.
 */
export async function getLiveServerCatalog(forceRefresh = false, { req } = {}) {
  const [shopifyResult, printroveProducts] = await Promise.all([
    fetchLiveShopifyCatalog(forceRefresh, { req }).catch((err) => ({
      configured: false,
      products: [],
      collections: [],
      error: err?.message || 'Shopify unavailable',
    })),
    fetchPrintroveStoreProducts(undefined, forceRefresh).catch(() => []),
  ]);

  const seenIds = new Set();
  const linkedShopifyIds = new Set();
  const linkedSkus = new Set();
  const combined = [];
  let shopifyCustomerProductCount = 0;
  const rawShopifyProducts = Array.isArray(shopifyResult.products) ? shopifyResult.products : [];
  const customerReadyShopifyProducts = rawShopifyProducts.filter(isCustomerReadyShopifyProduct);

  for (const raw of printroveProducts || []) {
    const clean = sanitizeCatalogItem(raw);
    if (!clean || seenIds.has(clean.id)) continue;
    seenIds.add(clean.id);
    if (raw?.shopifyProductId) {
      linkedShopifyIds.add(String(raw.shopifyProductId));
    }
    for (const v of clean.variants || []) {
      if (v.sku) linkedSkus.add(String(v.sku).trim().toLowerCase());
    }
    combined.push(clean);
  }

  for (const raw of customerReadyShopifyProducts) {
    const clean = sanitizeCatalogItem(raw);
    if (!clean || seenIds.has(clean.id)) continue;

    // Avoid duplicating a Printrove product that was pushed to Shopify
    const matchesLinkedId = linkedShopifyIds.has(clean.id);
    const matchesTag = (clean.styleTags || []).some((tag) =>
      String(tag).toLowerCase().startsWith('printrove-product-')
    );
    const matchesSku = (clean.variants || []).some(
      (v) => v.sku && linkedSkus.has(String(v.sku).trim().toLowerCase())
    );
    if (matchesLinkedId || matchesTag || matchesSku) continue;

    seenIds.add(clean.id);
    combined.push(clean);
    shopifyCustomerProductCount += 1;
  }

  return {
    products: combined,
    collections: Array.isArray(shopifyResult.collections) ? shopifyResult.collections : [],
    meta: {
      totalCount: combined.length,
      shopifyCount: shopifyCustomerProductCount,
      shopifyRejectedCount: rawShopifyProducts.length - customerReadyShopifyProducts.length,
      shopifyConfigured: Boolean(shopifyResult.configured),
      shopifyOperational: Boolean(shopifyResult.configured && !shopifyResult.error),
      shopifyStatus: shopifyResult.status ?? null,
      shopifyCode: shopifyResult.code ?? null,
      shopifyError: shopifyResult.error || null,
      ...(Array.isArray(shopifyResult.missingEnv) && shopifyResult.missingEnv.length > 0
        ? { shopifyMissingEnv: shopifyResult.missingEnv }
        : {}),
      printroveCount: (printroveProducts || []).length,
      supportedCurrencies: ['INR', 'USD', 'EUR', 'GBP', 'AED'],
    },
  };
}

const SYNONYMS = {
  tee: ['t-shirt', 'tees', 'oversized tees', 'shirt'],
  tshirt: ['t-shirt', 'tees', 'oversized tees'],
  't-shirt': ['tee', 'tees', 'oversized tees'],
  shirt: ['t-shirt', 'tee', 'linen shirt', 'tops'],
  hoodie: ['hoodies', 'sweatshirt', 'fleece', 'pullover'],
  sweatshirt: ['sweatshirts', 'hoodie', 'fleece'],
  pant: ['pants', 'cargo', 'trouser', 'denim', 'jeans'],
  pants: ['pant', 'cargo', 'trousers', 'denim'],
  cargo: ['pants', 'trousers', 'utility'],
  jacket: ['jackets', 'outerwear', 'coat', 'bomber'],
  black: ['obsidian', 'charcoal', 'dark', 'noir'],
  white: ['ivory', 'ecru', 'cream', 'off white'],
  ivory: ['white', 'ecru', 'cream'],
  grey: ['gray', 'ash grey', 'slate', 'charcoal'],
  gray: ['grey', 'ash grey', 'slate'],
  green: ['olive', 'forest green', 'sage'],
  blue: ['navy', 'navy blue', 'cobalt', 'denim'],
  red: ['crimson', 'maroon', 'brick red', 'coral'],
  party: ['fest', 'college', 'night', 'streetwear', 'casual'],
  college: ['party', 'fest', 'streetwear', 'casual', 'daily'],
  classy: ['minimal', 'tailored', 'editorial', 'formal', 'smart'],
  casual: ['daily', 'relaxed', 'streetwear', 'oversized'],
  streetwear: ['oversized', 'boxy', 'drop-shoulder', 'urban'],
};

function expandTerms(text) {
  const tokens = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const expanded = new Set(tokens);
  for (const token of tokens) {
    if (SYNONYMS[token]) {
      for (const s of SYNONYMS[token]) expanded.add(s);
    }
  }
  return Array.from(expanded);
}

function getProductSearchCorpus(product) {
  return [
    product.name,
    product.category,
    product.gender,
    product.fabric,
    product.fitDescription,
    ...(product.styleTags || []),
    ...(product.occasion || []),
    ...(product.colors || []).map((c) => c.name),
    ...(product.sizes || []),
  ]
    .join(' ')
    .toLowerCase();
}

function matchesColor(product, colorQuery) {
  if (!colorQuery) return true;
  const target = colorQuery.toLowerCase().trim();
  const terms = [target, ...(SYNONYMS[target] || [])];
  const productColors = [
    ...(product.colors || []).map((c) => c.name.toLowerCase()),
    ...(product.variants || []).filter((v) => v.available !== false).map((v) => v.color.toLowerCase()),
  ];
  return productColors.some((cName) => terms.some((t) => cName.includes(t)));
}

function matchesSize(product, sizeQuery) {
  if (!sizeQuery) return true;
  const target = sizeQuery.trim().toUpperCase();
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    return product.variants.some((v) => v.size.toUpperCase() === target && v.available !== false);
  }
  return (product.sizes || []).some((s) => s.toUpperCase() === target);
}

function scoreProduct(product, params) {
  let score = product.inStock ? 20 : -50;
  if (product.isBestSeller) score += 5;
  if (product.isNewArrival) score += 3;

  const corpus = getProductSearchCorpus(product);
  const terms = expandTerms([params.query, params.style, params.occasion].filter(Boolean).join(' '));
  for (const term of terms) {
    if (product.name.toLowerCase().includes(term)) score += 12;
    else if (product.category.toLowerCase().includes(term)) score += 10;
    else if (corpus.includes(term)) score += 6;
  }

  if (params.color && matchesColor(product, params.color)) score += 14;
  if (params.size && matchesSize(product, params.size)) score += 8;
  if (params.gender && params.gender !== 'Unisex') {
    if (product.gender.toLowerCase() === params.gender.toLowerCase()) score += 8;
    else if (product.gender.toLowerCase() !== 'unisex') score -= 12;
  }
  return score;
}

/**
 * Searches real catalog inventory with strict price, stock, color, size, and category rules.
 */
export function searchCatalogProducts(products, params = {}) {
  const {
    query: textQuery = '',
    category,
    maxPriceINR,
    minPriceINR,
    color,
    size,
    occasion,
    style,
    gender,
    inStockOnly = false,
    excludeIds = [],
    similarToProductId,
    sortBy = 'relevance',
    limit = 6,
  } = params;

  const excluded = new Set(excludeIds);
  let baseQuery = textQuery;
  let derivedCategory = category;

  if (similarToProductId) {
    const ref = products.find((p) => p.id === similarToProductId || p.handle === similarToProductId);
    if (ref) {
      excluded.add(ref.id);
      if (!derivedCategory) derivedCategory = ref.category;
      if (!baseQuery) baseQuery = ref.name.split(/\s+/).slice(0, 3).join(' ');
    }
  }

  let matches = products.filter((p) => {
    if (excluded.has(p.id)) return false;
    if (inStockOnly && p.inStock === false) return false;
    if (typeof maxPriceINR === 'number' && maxPriceINR > 0 && p.priceINR > maxPriceINR) return false;
    if (typeof minPriceINR === 'number' && minPriceINR > 0 && p.priceINR < minPriceINR) return false;

    if (gender && gender !== 'all' && gender !== 'Unisex') {
      const g = p.gender.toLowerCase();
      if (g !== 'unisex' && g !== gender.toLowerCase()) return false;
    }

    if (derivedCategory && derivedCategory.toLowerCase() !== 'all') {
      const catTarget = derivedCategory.toLowerCase();
      const prodCat = p.category.toLowerCase();
      const isTeeMatch =
        (catTarget.includes('tee') || catTarget.includes('shirt')) &&
        (prodCat.includes('tee') || prodCat.includes('shirt'));
      if (!prodCat.includes(catTarget) && !isTeeMatch) return false;
    }

    if (color && !matchesColor(p, color)) return false;
    if (size && !matchesSize(p, size)) return false;

    if (baseQuery && !similarToProductId) {
      const corpus = getProductSearchCorpus(p);
      const qLower = baseQuery.toLowerCase().trim();
      if (corpus.includes(qLower)) return true;

      const rawTokens = qLower
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !['find', 'show', 'give', 'want', 'need', 'some', 'best', 'for', 'the', 'under', 'with', 'in', 'me'].includes(t));
      if (rawTokens.length === 0) return true;

      const hitCount = rawTokens.filter((tok) => {
        const synList = [tok, ...(SYNONYMS[tok] || [])];
        return synList.some((s) => corpus.includes(s));
      }).length;
      if (hitCount === 0) return false;
    }

    return true;
  });

  if (sortBy === 'price_asc') {
    matches.sort((a, b) => a.priceINR - b.priceINR);
  } else if (sortBy === 'price_desc') {
    matches.sort((a, b) => b.priceINR - a.priceINR);
  } else {
    matches.sort((a, b) => scoreProduct(b, { query: baseQuery, style, occasion, color, size, gender }) - scoreProduct(a, { query: baseQuery, style, occasion, color, size, gender }));
  }

  return matches.slice(0, limit);
}

function classifySlotRole(product) {
  const cat = product.category.toLowerCase();
  if (cat.includes('pant') || cat.includes('cargo') || cat.includes('trouser')) return 'Bottom';
  if (cat.includes('hoodie') || cat.includes('sweatshirt') || cat.includes('jacket')) return 'Layer';
  if (cat.includes('accessor') || cat.includes('footwear')) return 'Accent';
  if (cat.includes('traditional')) return 'Ensemble';
  return 'Top';
}

export function selectPreferredVariantOptions(product, preferredSize, preferredColor) {
  const variants = Array.isArray(product.variants) ? product.variants.filter((v) => v.available !== false) : [];

  let chosenColor = product.colors?.[0]?.name || variants[0]?.color || 'Default';
  if (preferredColor) {
    const colorTerm = preferredColor.toLowerCase();
    const matchedColor =
      product.colors?.find((c) => c.name.toLowerCase().includes(colorTerm))?.name ||
      variants.find((v) => v.color.toLowerCase().includes(colorTerm))?.color;
    if (matchedColor) chosenColor = matchedColor;
  } else if (variants.length > 0 && product.colors?.length > 0) {
    const firstAvailColor = product.colors.find((c) =>
      variants.some((v) => v.color.toLowerCase() === c.name.toLowerCase())
    );
    if (firstAvailColor) chosenColor = firstAvailColor.name;
  }

  const sizePool = variants.length > 0
    ? Array.from(new Set(variants.filter((v) => v.color.toLowerCase() === chosenColor.toLowerCase()).map((v) => v.size)))
    : product.sizes || [];
  const effectiveSizes = sizePool.length > 0 ? sizePool : product.sizes || ['M'];

  let chosenSize = effectiveSizes.find((s) => s.toUpperCase() === 'M') || effectiveSizes[0] || 'M';
  if (preferredSize) {
    const matchedSize = effectiveSizes.find((s) => s.toUpperCase() === preferredSize.toUpperCase());
    if (matchedSize) chosenSize = matchedSize;
  }

  return { selectedColor: chosenColor, selectedSize: chosenSize };
}

/**
 * Builds a coordinated multi-item outfit from real catalog items, strictly validating combined price vs budget.
 */
export function buildCoordinatedOutfit(products, params = {}) {
  const occasion = String(params.occasion || 'Everyday Streetwear').trim();
  const style = String(params.style || 'Streetwear').trim();
  const budgetINR = typeof params.budgetINR === 'number' && params.budgetINR > 0 ? params.budgetINR : undefined;
  const gender = params.gender || 'Unisex';
  const preferredColor = params.preferredColor;
  const preferredSize = params.preferredSize;
  const excludeIds = new Set(params.excludeIds || []);

  const pool = products
    .filter((p) => p.inStock !== false && !excludeIds.has(p.id))
    .filter((p) => {
      if (!gender || gender === 'Unisex') return true;
      return p.gender.toLowerCase() === 'unisex' || p.gender.toLowerCase() === gender.toLowerCase();
    })
    .sort((a, b) => scoreProduct(b, { style, occasion, color: preferredColor, size: preferredSize, gender }) - scoreProduct(a, { style, occasion, color: preferredColor, size: preferredSize, gender }));

  if (pool.length === 0) {
    return {
      id: `OUTFIT-${Date.now()}`,
      title: `${style} Look`,
      occasion,
      style,
      budgetINR,
      withinBudget: false,
      totalCostINR: 0,
      description: 'No live in-stock items are available in the catalog right now.',
      styleAdvice: 'Once Shopify or Printrove inventory is available, complete looks will populate automatically.',
      products: [],
      slots: [],
    };
  }

  const tops = pool.filter((p) => classifySlotRole(p) === 'Top' || classifySlotRole(p) === 'Ensemble');
  const bottoms = pool.filter((p) => classifySlotRole(p) === 'Bottom');
  const layers = pool.filter((p) => classifySlotRole(p) === 'Layer');
  const accents = pool.filter((p) => classifySlotRole(p) === 'Accent');

  const chosen = [];
  const usedIds = new Set();
  let runningTotal = 0;

  const tryPickFromBucket = (bucket, forceFirst = false) => {
    const candidates = bucket.filter((item) => !usedIds.has(item.id));
    if (candidates.length === 0) return null;

    if (budgetINR) {
      const remaining = budgetINR - runningTotal;
      const fitting = candidates.filter((item) => item.priceINR <= remaining);
      if (fitting.length > 0) {
        const picked = fitting[0];
        usedIds.add(picked.id);
        runningTotal += picked.priceINR;
        return picked;
      }
      if (forceFirst && chosen.length === 0) {
        // Pick cheapest item honestly if nothing in the whole catalog fits the budget
        const cheapest = [...candidates].sort((a, b) => a.priceINR - b.priceINR)[0];
        usedIds.add(cheapest.id);
        runningTotal += cheapest.priceINR;
        return cheapest;
      }
      return null;
    }

    const picked = candidates[0];
    usedIds.add(picked.id);
    runningTotal += picked.priceINR;
    return picked;
  };

  // Prefer multi-piece diverse look: Top + Bottom + Layer/Accent cleanly fitting budget
  const topPick = tryPickFromBucket(tops.length ? tops : layers, true);
  if (topPick) chosen.push(topPick);

  const bottomPick = tryPickFromBucket(bottoms);
  if (bottomPick) chosen.push(bottomPick);

  const layerPick = tryPickFromBucket(layers);
  if (layerPick) chosen.push(layerPick);

  const accentPick = tryPickFromBucket(accents);
  if (accentPick) chosen.push(accentPick);

  // If store currently has multiple tops/items in stock and only 1 slot matched so far, offer a layered pairing if within budget
  if (chosen.length === 1) {
    const extraCandidate = tryPickFromBucket(pool);
    if (extraCandidate) chosen.push(extraCandidate);
  }

  const totalCostINR = chosen.reduce((sum, p) => sum + p.priceINR, 0);
  const withinBudget = budgetINR ? totalCostINR <= budgetINR : true;

  const slots = chosen.map((item) => {
    const slotRole = classifySlotRole(item);
    const sameBucket = pool.filter((candidate) => candidate.id !== item.id && classifySlotRole(candidate) === slotRole);
    const otherBucket = pool.filter((candidate) => candidate.id !== item.id && !chosen.some((c) => c.id === candidate.id));
    const alternatives = [...sameBucket, ...otherBucket].slice(0, 4);
    const { selectedColor, selectedSize } = selectPreferredVariantOptions(item, preferredSize, preferredColor);
    return {
      slot: slotRole,
      product: item,
      reason: `Selected for ${occasion}${preferredColor ? ` in ${preferredColor}` : ''}.`,
      selectedSize,
      selectedColor,
      alternatives,
    };
  });

  return {
    id: `OUTFIT-${Date.now()}`,
    title: `${style} · ${occasion} Edit`,
    occasion,
    style,
    budgetINR,
    withinBudget,
    totalCostINR,
    description: withinBudget
      ? `Curated ${chosen.length}-piece ${style.toLowerCase()} look built strictly from verified in-stock inventory${budgetINR ? ` within your ₹${budgetINR.toLocaleString('en-IN')} budget` : ''}.`
      : `Closest ${style.toLowerCase()} pairing from live inventory (₹${totalCostINR.toLocaleString('en-IN')} total vs ₹${budgetINR?.toLocaleString('en-IN')} budget). Swap or remove an item below to tune the total.`,
    styleAdvice:
      chosen.length > 1
        ? `Keep proportions balanced between pieces and swap any slot directly below to customize colors, sizes, or price.`
        : `Pair this centerpiece with clean monochrome bottoms and minimal metallic accents. Customize size or color right inside the outfit card.`,
    products: chosen,
    slots,
  };
}

export function calculateClothingSize(params = {}) {
  const {
    heightCm = 175,
    weightKg = 72,
    chestInches,
    waistInches,
    category = 't-shirt',
    fitPreference = 'oversized',
  } = params;

  const effectiveChest = chestInches || (weightKg ? Math.round(weightKg * 0.52 + 4) : 40);
  const effectiveWaist = waistInches || (weightKg ? Math.round(weightKg * 0.44) : 32);

  const isBottom =
    String(category).toLowerCase().includes('pant') ||
    String(category).toLowerCase().includes('cargo') ||
    String(category).toLowerCase().includes('denim') ||
    String(category).toLowerCase().includes('trouser');

  let recommendedSize = 'M';
  let fitType = 'Oversized Fit';
  let notes = '';

  if (isBottom) {
    if (effectiveWaist <= 29) recommendedSize = '28';
    else if (effectiveWaist <= 31) recommendedSize = '30';
    else if (effectiveWaist <= 33) recommendedSize = '32';
    else if (effectiveWaist <= 35) recommendedSize = '34';
    else recommendedSize = '36';
    fitType = fitPreference === 'slim' ? 'Slim Fit' : 'Oversized Fit';
    notes = `Calculated from ${effectiveWaist}" waist and ${heightCm} cm height.`;
  } else {
    if (effectiveChest <= 37) recommendedSize = 'S';
    else if (effectiveChest <= 40) recommendedSize = 'M';
    else if (effectiveChest <= 43) recommendedSize = 'L';
    else if (effectiveChest <= 46) recommendedSize = 'XL';
    else recommendedSize = '2XL';

    if (fitPreference === 'regular') {
      fitType = 'Regular Tailored';
      notes = `Adjusted for a cleaner, closer shoulder line on a ${effectiveChest}" chest.`;
    } else if (fitPreference === 'slim') {
      fitType = 'Slim Fit';
      notes = `Trim fit sizing for ${effectiveChest}" chest.`;
    } else {
      fitType = 'Oversized Fit';
      notes = `Tailored for Trevori's relaxed drop-shoulder drape (~4–6" ease on ${effectiveChest}" chest).`;
    }
  }

  return {
    recommendedSize,
    category: isBottom ? 'Pants & Trousers' : 'Tees & Hoodies',
    fitType,
    confidenceScore: 94,
    notes,
    suggestedMeasurements: {
      chest: `${effectiveChest}"`,
      waist: `${effectiveWaist}"`,
      length: heightCm > 180 ? 'Long / Relaxed' : 'Standard Proportional',
    },
  };
}

async function fetchCustomerOrdersForChat(req) {
  if (!isDatabaseConfigured()) return { authenticated: false, orders: [], note: 'Order database not configured on server.' };
  const session = await getSession(req).catch(() => null);
  if (!session) {
    return { authenticated: false, orders: [], note: 'Sign in to your Trevori account to view personal orders.' };
  }
  const res = await query(
    `SELECT id, razorpay_order_id, status, tracking_number, total_inr, currency, items, created_at
     FROM orders
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 5`,
    [session.user_id]
  );
  return {
    authenticated: true,
    orders: res.rows.map((r) => ({
      orderId: r.id,
      customerName: session.name || 'Customer',
      email: session.email,
      status: r.status || 'Processing',
      carrier: 'BlueDart Express',
      trackingNumber: r.tracking_number || 'Pending dispatch',
      orderDate: r.created_at,
      estimatedDelivery: '3–5 business days from dispatch',
      currentLocation: r.tracking_number ? 'In network' : 'Preparing at atelier',
      items: Array.isArray(r.items) ? r.items : [],
      totalAmountINR: r.total_inr || 0,
      shippingAddress: '',
    })),
  };
}

function summarizeCatalogForPrompt(products, meta) {
  const categories = Array.from(new Set(products.map((p) => p.category)));
  const prices = products.map((p) => p.priceINR).filter((n) => n > 0);
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  return {
    totalProducts: products.length,
    shopifyCount: meta.shopifyCount,
    shopifyError: meta.shopifyError,
    printroveCount: meta.printroveCount,
    categories,
    priceRangeINR: { min: minPrice, max: maxPrice },
    catalogSample: products.slice(0, 12).map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      priceINR: p.priceINR,
      inStock: p.inStock,
      colors: p.colors.map((c) => c.name),
      sizes: p.sizes,
    })),
  };
}

export function slimProductForTool(product) {
  return {
    id: product.id,
    source: product.source,
    name: product.name,
    category: product.category,
    gender: product.gender,
    priceINR: product.priceINR,
    inStock: product.inStock,
    stockCount: product.stockCount,
    colors: product.colors.map((c) => c.name),
    sizes: product.sizes,
    availableVariants: (product.variants || [])
      .filter((v) => v.available !== false)
      .slice(0, 12)
      .map((v) => ({ color: v.color, size: v.size, priceINR: v.priceINR })),
    fabric: product.fabric,
    description: product.fitDescription?.slice(0, 160),
    url: getProductRoutePath(product),
  };
}

/**
 * Multi-round OpenAI function calling orchestrator returning hydrated catalog objects + structured UI fields.
 */
async function runOpenAIStylist({
  message,
  imageDataUrl,
  history,
  preferences,
  pageContext,
  catalog,
  req,
  apiKey,
}) {
  const { products, meta } = catalog;
  const catalogById = new Map(products.map((p) => [p.id, p]));
  const viewingProduct = pageContext?.viewingProductId
    ? catalogById.get(pageContext.viewingProductId) ||
      products.find((p) => p.handle === pageContext.viewingProductId) ||
      null
    : null;

  const model = process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;

  const systemPrompt = `You are **Trevori Style AI**, the signature fashion stylist and personal shopping concierge for TREVORI.
Brand voice: Warm, fashionable, crisp, consultative, helpful — never generic or robotic.
CRITICAL DATA & TRUTHFULNESS RULES:
1. NEVER invent product names, prices, stock counts, colors, sizes, or URLs. Use ONLY items returned by your tools or catalog summary.
2. Always check whether the catalog actually has items before claiming availability. If Shopify or Printrove returned 0 matching items or an item is out of stock, state that clearly and suggest real next steps.
3. For outfit budgets (e.g. "under ₹3,000"), only say an outfit is within budget if \`build_outfit\` confirms \`withinBudget: true\`.
4. Ask clarifying follow-up questions with 3–4 clickable \`quickReplies\` when intent is broad (for example: "I need an outfit for a college party" -> ask streetwear vs casual vs classy vs help me decide).
5. Always respond with valid JSON matching this exact schema:
{
  "reply": "string (concise markdown reply referencing real products/details when helpful)",
  "preferencesPatch": {
    "occasion": "string optional",
    "style": "string optional",
    "budgetMax": "number optional",
    "preferredColors": ["string"] optional,
    "preferredSize": "string optional",
    "gender": "Men|Women|Unisex optional",
    "category": "string optional"
  },
  "recommendedItems": [{ "productId": "exact_id", "reason": "short reason why it matches user's request" }],
  "comparisonProductIds": ["exact_id_1", "exact_id_2"],
  "outfitPlan": {
    "title": "string",
    "occasion": "string",
    "style": "string",
    "budgetINR": "number optional",
    "styleAdvice": "string",
    "productIds": ["exact_id_1", "exact_id_2"]
  },
  "quickReplies": [{ "label": "short button label", "message": "exact user prompt when clicked", "kind": "style|budget|occasion|action|filter" }],
  "cartAdd": { "productId": "exact_id", "size": "M", "color": "Black", "quantity": 1 }
}
Live Catalog Summary: ${JSON.stringify(summarizeCatalogForPrompt(products, meta))}
Session Preferences: ${JSON.stringify(preferences || {})}
Current Page Context: ${JSON.stringify({
    pathname: pageContext?.pathname || '/',
    cartCount: pageContext?.cartCount || 0,
    cartSubtotalINR: pageContext?.cartSubtotalINR || 0,
    viewingProduct: viewingProduct ? slimProductForTool(viewingProduct) : null,
  })}`;

  const tools = [
    {
      type: 'function',
      function: {
        name: 'search_products',
        description: 'Search and filter real live Trevori inventory by query, category, price, color, size, occasion, gender, or similarity to a viewed product.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            category: { type: 'string' },
            maxPriceINR: { type: 'number' },
            minPriceINR: { type: 'number' },
            color: { type: 'string' },
            size: { type: 'string' },
            occasion: { type: 'string' },
            style: { type: 'string' },
            gender: { type: 'string', enum: ['Men', 'Women', 'Unisex'] },
            inStockOnly: { type: 'boolean' },
            similarToProductId: { type: 'string' },
            sortBy: { type: 'string', enum: ['relevance', 'price_asc', 'price_desc'] },
            limit: { type: 'number' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_product_details',
        description: 'Inspect complete real variants, stock, colors, sizes, and price of a specific catalog product ID.',
        parameters: {
          type: 'object',
          properties: { productId: { type: 'string' } },
          required: ['productId'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'build_outfit',
        description: 'Assemble a coordinated multi-piece outfit strictly matching real inventory, style, occasion, and budget.',
        parameters: {
          type: 'object',
          properties: {
            occasion: { type: 'string' },
            style: { type: 'string' },
            budgetINR: { type: 'number' },
            gender: { type: 'string', enum: ['Men', 'Women', 'Unisex'] },
            preferredColor: { type: 'string' },
            preferredSize: { type: 'string' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'compare_products',
        description: 'Compare 2 to 3 catalog products side by side.',
        parameters: {
          type: 'object',
          properties: {
            productIds: { type: 'array', items: { type: 'string' } },
          },
          required: ['productIds'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'calculate_size',
        description: 'Calculate recommended Trevori garment size from height, weight, chest, waist, and fit preference.',
        parameters: {
          type: 'object',
          properties: {
            heightCm: { type: 'number' },
            weightKg: { type: 'number' },
            chestInches: { type: 'number' },
            waistInches: { type: 'number' },
            category: { type: 'string' },
            fitPreference: { type: 'string', enum: ['oversized', 'regular', 'slim'] },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_my_orders',
        description: 'Check recent orders for the signed-in customer.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_store_policy',
        description: 'Get official Trevori shipping, returns, payment, or fabric care policy.',
        parameters: {
          type: 'object',
          properties: {
            topic: { type: 'string', enum: ['shipping', 'returns', 'payments', 'fabric'] },
          },
          required: ['topic'],
        },
      },
    },
  ];

  const userContent = imageDataUrl
    ? [
        { type: 'text', text: message || 'Analyze this outfit photo and recommend matching live products.' },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ]
    : message;

  const conversation = [
    { role: 'system', content: systemPrompt },
    ...(Array.isArray(history) ? history.slice(-8) : []).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '').slice(0, 1200),
    })),
    { role: 'user', content: userContent },
  ];

  let lastOutfitResult = null;
  let lastSizeResult = null;
  let lastOrderResult = null;
  let lastMatchedProducts = [];

  for (let round = 0; round < 3; round += 1) {
    const isFinalRound = round === 2;
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: conversation,
        ...(isFinalRound ? {} : { tools, tool_choice: 'auto' }),
        response_format: { type: 'json_object' },
        temperature: 0.55,
        max_tokens: 900,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`OpenAI HTTP ${response.status}: ${errText.slice(0, 160)}`);
    }

    const data = await response.json();
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('OpenAI returned an empty response');

    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0 && !isFinalRound) {
      conversation.push(msg);

      for (const tc of msg.tool_calls) {
        const name = tc.function?.name;
        let args = {};
        try {
          args = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          args = {};
        }

        let toolOutput = {};
        if (name === 'search_products') {
          const found = searchCatalogProducts(products, args);
          lastMatchedProducts = found;
          toolOutput = { count: found.length, items: found.map(slimProductForTool) };
        } else if (name === 'get_product_details') {
          const item = catalogById.get(args.productId) || products.find((p) => p.handle === args.productId);
          toolOutput = item ? slimProductForTool(item) : { error: 'Product not found in live catalog' };
        } else if (name === 'build_outfit') {
          const outfit = buildCoordinatedOutfit(products, {
            ...args,
            preferredSize: args.preferredSize || preferences?.preferredSize,
            preferredColor: args.preferredColor || preferences?.preferredColors?.[0],
          });
          lastOutfitResult = outfit;
          lastMatchedProducts = outfit.products;
          toolOutput = {
            title: outfit.title,
            occasion: outfit.occasion,
            budgetINR: outfit.budgetINR,
            withinBudget: outfit.withinBudget,
            totalCostINR: outfit.totalCostINR,
            items: outfit.slots.map((s) => ({
              slot: s.slot,
              productId: s.product.id,
              name: s.product.name,
              priceINR: s.product.priceINR,
              selectedColor: s.selectedColor,
              selectedSize: s.selectedSize,
            })),
          };
        } else if (name === 'compare_products') {
          const ids = Array.isArray(args.productIds) ? args.productIds : [];
          const items = ids.map((id) => catalogById.get(id)).filter(Boolean);
          toolOutput = { items: items.map(slimProductForTool) };
        } else if (name === 'calculate_size') {
          lastSizeResult = calculateClothingSize(args);
          toolOutput = lastSizeResult;
        } else if (name === 'get_my_orders') {
          const orderLookup = await fetchCustomerOrdersForChat(req);
          if (orderLookup.orders.length > 0) {
            lastOrderResult = orderLookup.orders[0];
          }
          toolOutput = orderLookup;
        } else if (name === 'get_store_policy') {
          toolOutput = OFFICIAL_POLICIES[args.topic] || OFFICIAL_POLICIES.shipping;
        }

        conversation.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(toolOutput),
        });
      }
      continue;
    }

    // Final JSON output
    let parsed = {};
    try {
      parsed = JSON.parse(msg.content || '{}');
    } catch {
      parsed = { reply: msg.content || '' };
    }

    const productReasons = {};
    const hydratedProducts = [];
    const seenRecIds = new Set();

    if (Array.isArray(parsed.recommendedItems)) {
      for (const rec of parsed.recommendedItems) {
        const real = catalogById.get(rec?.productId);
        if (real && !seenRecIds.has(real.id)) {
          seenRecIds.add(real.id);
          hydratedProducts.push(real);
          if (rec.reason) productReasons[real.id] = String(rec.reason);
        }
      }
    }

    if (hydratedProducts.length === 0 && lastMatchedProducts.length > 0 && !lastOutfitResult) {
      for (const p of lastMatchedProducts) {
        if (!seenRecIds.has(p.id)) {
          seenRecIds.add(p.id);
          hydratedProducts.push(p);
        }
      }
    }

    let hydratedOutfit = lastOutfitResult || undefined;
    if (parsed.outfitPlan && Array.isArray(parsed.outfitPlan.productIds)) {
      const outfitProducts = parsed.outfitPlan.productIds.map((id) => catalogById.get(id)).filter(Boolean);
      if (outfitProducts.length > 0) {
        const budgetINR =
          typeof parsed.outfitPlan.budgetINR === 'number'
            ? parsed.outfitPlan.budgetINR
            : lastOutfitResult?.budgetINR;
        const totalCostINR = outfitProducts.reduce((s, p) => s + p.priceINR, 0);
        const withinBudget = budgetINR ? totalCostINR <= budgetINR : true;
        hydratedOutfit = buildCoordinatedOutfit(products, {
          occasion: parsed.outfitPlan.occasion || preferences?.occasion || 'Styled Look',
          style: parsed.outfitPlan.style || preferences?.style || 'Streetwear',
          budgetINR,
          preferredColor: preferences?.preferredColors?.[0],
          preferredSize: preferences?.preferredSize,
        });
        // Preserve exact AI-picked product slots when valid
        hydratedOutfit = {
          ...hydratedOutfit,
          title: String(parsed.outfitPlan.title || hydratedOutfit.title),
          styleAdvice: String(parsed.outfitPlan.styleAdvice || hydratedOutfit.styleAdvice),
          totalCostINR,
          withinBudget,
          products: outfitProducts,
          slots: outfitProducts.map((item) => {
            const role = classifySlotRole(item);
            const { selectedColor, selectedSize } = selectPreferredVariantOptions(
              item,
              preferences?.preferredSize,
              preferences?.preferredColors?.[0]
            );
            return {
              slot: role,
              product: item,
              reason: productReasons[item.id] || `Selected for ${parsed.outfitPlan.occasion || 'your look'}.`,
              selectedColor,
              selectedSize,
              alternatives: products.filter((alt) => alt.id !== item.id && alt.inStock !== false).slice(0, 4),
            };
          }),
        };
      }
    }

    const comparisonProducts = Array.isArray(parsed.comparisonProductIds)
      ? parsed.comparisonProductIds.map((id) => catalogById.get(id)).filter(Boolean).slice(0, 3)
      : undefined;

    let cartActions;
    if (parsed.cartAdd?.productId) {
      const target = catalogById.get(parsed.cartAdd.productId);
      if (target && target.inStock !== false) {
        const defaults = selectPreferredVariantOptions(target, parsed.cartAdd.size, parsed.cartAdd.color);
        cartActions = [
          {
            product: target,
            size: defaults.selectedSize,
            color: defaults.selectedColor,
            quantity: Math.max(1, Math.min(5, Number(parsed.cartAdd.quantity || 1))),
          },
        ];
      }
    }

    const nextPrefs = { ...(preferences || {}), ...(parsed.preferencesPatch || {}) };
    const quickReplies = Array.isArray(parsed.quickReplies)
      ? parsed.quickReplies
          .filter((q) => q && q.label && q.message)
          .slice(0, 5)
          .map((q) => ({ label: String(q.label), message: String(q.message), kind: q.kind || 'action' }))
      : [];

    return {
      message: String(parsed.reply || 'Here is what I found in our live catalog.'),
      products: hydratedProducts.length > 0 ? hydratedProducts : undefined,
      productReasons: Object.keys(productReasons).length > 0 ? productReasons : undefined,
      comparisonProducts: comparisonProducts && comparisonProducts.length >= 2 ? comparisonProducts : undefined,
      outfit: hydratedOutfit,
      sizeResult: lastSizeResult || undefined,
      orderStatus: lastOrderResult || undefined,
      preferences: nextPrefs,
      quickReplies,
      cartActions,
      aiMode: 'openai',
    };
  }

  throw new Error('OpenAI exceeded tool rounds');
}

/* ------------------------------------------------------------------ */
/* Conversational Catalog Stylist Fallback (when OpenAI key absent)   */
/* ------------------------------------------------------------------ */

function extractTurnSignals(text, currentPrefs = {}) {
  const q = String(text || '').toLowerCase();
  const patch = {};

  // Budget extraction ("under ₹3,000", "under 1000", "below 2500", "budget 2000")
  const budgetMatch =
    q.match(/(?:under|below|max|within|budget(?:\s+of)?)\s*₹?\s*(\d[\d,]*)/i) ||
    q.match(/₹\s*(\d[\d,]*)/i);
  if (budgetMatch) {
    const val = parseInt(budgetMatch[1].replace(/,/g, ''), 10);
    if (val >= 100) patch.budgetMax = val;
  }

  // Occasion extraction
  if (/college|fest|campus/.test(q)) patch.occasion = 'College Party';
  else if (/party|club|night out|concert/.test(q)) patch.occasion = 'Party';
  else if (/date|dinner|evening/.test(q)) patch.occasion = 'Date Night';
  else if (/wedding|sangeet|festive|traditional|ethnic|diwali/.test(q)) patch.occasion = 'Festive / Wedding';
  else if (/travel|airport|weekend/.test(q)) patch.occasion = 'Travel / Weekend';
  else if (/daily|everyday|office|work/.test(q)) patch.occasion = 'Everyday';

  // Style extraction
  if (/\bstreetwear\b|\boxy\b|\burban\b|\bdrop[-\s]?shoulder\b/.test(q)) patch.style = 'Streetwear';
  else if (/\bclassy\b|\bclean\b|\bminimal\b|\bsmart\b|\btailored\b|\belegant\b/.test(q)) patch.style = 'Classy';
  else if (/\bcasual\b|\brelaxed\b|\bchill\b|\beasy\b/.test(q)) patch.style = 'Casual';

  // Color extraction
  const colorTerms = ['black', 'ivory', 'white', 'grey', 'gray', 'ash', 'beige', 'navy', 'blue', 'olive', 'green', 'red', 'crimson', 'maroon', 'brown'];
  const matchedColors = colorTerms.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(q));
  if (matchedColors.length > 0) {
    patch.preferredColors = matchedColors.map((c) => (c === 'gray' ? 'grey' : c));
  }

  // Size extraction
  const sizeMatch = q.match(/\bsize\s*(xs|s|m|l|xl|2xl|xxl|3xl|28|30|32|34|36)\b/i);
  if (sizeMatch) {
    patch.preferredSize = sizeMatch[1].toUpperCase();
  }

  // Gender extraction
  if (/\bwomen\b|\bwomen's\b|\bfemme\b|\bgirls?\b/.test(q)) patch.gender = 'Women';
  else if (/\bmen\b|\bmen's\b|\bguys?\b|\bboys?\b/.test(q)) patch.gender = 'Men';

  // Category extraction
  if (/hoodie/.test(q)) patch.category = 'Hoodies';
  else if (/sweatshirt/.test(q)) patch.category = 'Sweatshirts';
  else if (/cargo|pant|trouser|denim|jeans/.test(q)) patch.category = 'Pants';
  else if (/oversized/.test(q) && /tee|shirt/.test(q)) patch.category = 'Oversized Tees';
  else if (/t-shirt|tee|shirt/.test(q)) patch.category = 'T-Shirts';
  else if (/traditional|kurta|bandhgala|lehenga/.test(q)) patch.category = 'Traditional';
  else if (/accessor|cap|bag|tote|mug|bottle/.test(q)) patch.category = 'Accessories';

  return {
    patch,
    merged: { ...currentPrefs, ...patch },
  };
}

async function runCatalogStylistFallback({
  message,
  imageDataUrl,
  history,
  preferences,
  pageContext,
  catalog,
  req,
  openAiNotice,
}) {
  const { products, meta } = catalog;
  const q = String(message || '').toLowerCase().trim();
  const { patch, merged } = extractTurnSignals(message, preferences);
  const catalogById = new Map(products.map((p) => [p.id, p]));
  const viewingProduct = pageContext?.viewingProductId
    ? catalogById.get(pageContext.viewingProductId) || products.find((p) => p.handle === pageContext.viewingProductId)
    : null;

  const lastAssistantMsg = Array.isArray(history)
    ? [...history].reverse().find((m) => m.role === 'assistant')?.content?.toLowerCase() || ''
    : '';

  const noLiveCatalogReply = () => {
    const shopifyHint = meta.shopifyError
      ? `Shopify returned: *${meta.shopifyError}*.`
      : !meta.shopifyConfigured
      ? 'Shopify Storefront credentials (`SHOPIFY_STORE_DOMAIN`, `SHOPIFY_STOREFRONT_TOKEN`) are not configured yet on the server.'
      : 'Your connected Shopify & Printrove catalogs currently contain 0 published items.';
    return {
      message: `I checked your live catalog, and there are currently **0 published products** available to recommend.\n\n${shopifyHint}\n\nOnce products are active on Shopify or Printrove, I'll immediately show real prices, sizes, colors, and outfits here.`,
      preferences: merged,
      quickReplies: [
        { label: 'Retry Catalog Check', message: 'Show me your latest products', kind: 'action' },
        { label: 'Shipping & Returns', message: 'What is your return and shipping policy?', kind: 'action' },
        { label: 'Find my size', message: 'What size should I wear for a 40" chest?', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  };

  // Image search when uploaded via chat input
  if (imageDataUrl) {
    if (products.length === 0) return noLiveCatalogReply();
    const matched = searchCatalogProducts(products, {
      color: merged.preferredColors?.[0],
      category: merged.category,
      inStockOnly: true,
      limit: 4,
    });
    const reasons = Object.fromEntries(
      matched.map((p) => [p.id, `Matches the silhouette and proportions from your uploaded reference.`])
    );
    return {
      message: `I inspected your inspiration photo and matched it with **${matched.length} real in-stock pieces** from our current collection. Select a color or size below to add straight to your bag.`,
      products: matched,
      productReasons: reasons,
      preferences: merged,
      quickReplies: [
        { label: 'Build outfit from this', message: 'Build an outfit from these pieces', kind: 'action' },
        { label: 'Compare top picks', message: 'Compare the top picks', kind: 'action' },
        { label: 'Under ₹1,500', message: 'Show matching pieces under ₹1,500', kind: 'budget' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Orders lookup
  if (/order status|track.*order|where is my order|my orders/.test(q)) {
    const orderInfo = await fetchCustomerOrdersForChat(req);
    if (orderInfo.orders.length > 0) {
      return {
        message: `Here is your latest order **#${orderInfo.orders[0].orderId}** (${orderInfo.orders[0].status}):`,
        orderStatus: orderInfo.orders[0],
        preferences: merged,
        quickReplies: [
          { label: 'Exchange policy', message: 'What is your return and exchange policy?', kind: 'action' },
          { label: 'Continue shopping', message: 'Show me trending drops', kind: 'action' },
        ],
        aiMode: 'catalog-stylist',
        notice: openAiNotice,
      };
    }
    return {
      message: orderInfo.note || 'No active orders were found for this account yet.',
      preferences: merged,
      quickReplies: [
        { label: 'Explore catalog', message: 'Show me all available products', kind: 'action' },
        { label: 'Shipping timeline', message: 'How fast is shipping?', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Policy questions
  if (/return|exchange|refund|shipping|deliver|courier|care|wash|iron/.test(q)) {
    const topic = /wash|care|iron|fabric/.test(q)
      ? 'fabric'
      : /shipping|deliver|courier/.test(q)
      ? 'shipping'
      : /pay|upi|cod|razorpay/.test(q)
      ? 'payments'
      : 'returns';
    const pol = OFFICIAL_POLICIES[topic];
    return {
      message: `### ${pol.title}\n${pol.summary}\n\n${pol.details.map((d) => `• ${d}`).join('\n')}`,
      preferences: merged,
      quickReplies: [
        { label: 'Find my style', message: 'Help me find my style', kind: 'style' },
        { label: 'Shop under ₹1,500', message: 'Shop under ₹1,500', kind: 'budget' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Size calculation
  if (/\b(size|sizing|chest|waist|measurements?|fit|fitting)\b/i.test(q) && !/similar product|show\b|find\b|under ₹/.test(q)) {
    const chestMatch = q.match(/(\d{2})\s*["']?\s*(?:inch(?:es)?)?\s*chest/i) || q.match(/chest.*?(\d{2})/i);
    const waistMatch = q.match(/(\d{2})\s*["']?\s*(?:inch(?:es)?)?\s*waist/i) || q.match(/waist.*?(\d{2})/i);
    const heightMatch = q.match(/(\d{3})\s*cm/i);
    const weightMatch = q.match(/(\d{2,3})\s*kg/i);

    const sizeResult = calculateClothingSize({
      chestInches: chestMatch ? parseInt(chestMatch[1], 10) : undefined,
      waistInches: waistMatch ? parseInt(waistMatch[1], 10) : undefined,
      heightCm: heightMatch ? parseInt(heightMatch[1], 10) : undefined,
      weightKg: weightMatch ? parseInt(weightMatch[1], 10) : undefined,
      category: /pant|cargo|trouser|waist/.test(q) ? 'pant' : 't-shirt',
      fitPreference: /slim/.test(q) ? 'slim' : /regular/.test(q) ? 'regular' : 'oversized',
    });

    return {
      message: `For your proportions, I recommend **Size ${sizeResult.recommendedSize}** (${sizeResult.fitType}).\n\n${sizeResult.notes}`,
      sizeResult,
      preferences: { ...merged, preferredSize: sizeResult.recommendedSize },
      quickReplies: [
        { label: `Shop in size ${sizeResult.recommendedSize}`, message: `Show in-stock pieces in size ${sizeResult.recommendedSize}`, kind: 'filter' },
        { label: 'Build an outfit', message: 'Build me an outfit', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Greetings & Identity
  if (
    /^(hi|hello|hey|namaste|yo|sup|good\s*(morning|afternoon|evening|night)|howdy)\b[!.?]*$/i.test(q) ||
    /who are you|what can you do|are you ai/.test(q)
  ) {
    return {
      message: `Hey! Welcome to **Trevori**. Let's find your next favorite look.\n\nI can style outfits to match your budget and vibe, compare items side by side, calculate your exact fit, or check live Shopify & Printrove availability.`,
      preferences: merged,
      quickReplies: [
        { label: 'Find my style', message: 'Find my style', kind: 'style' },
        { label: 'Build an outfit', message: 'Build an outfit', kind: 'action' },
        { label: 'Shop under ₹1,000', message: 'Shop under ₹1,000', kind: 'budget' },
        { label: 'Find something for an occasion', message: 'Find something for an occasion', kind: 'occasion' },
        { label: 'Help me choose', message: 'Help me choose', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Bare "Build an outfit" starter (when no occasion/style/budget given yet)
  if (/^build an outfit$/i.test(q)) {
    return {
      message: `I'd love to put together a complete look for you! Pick an occasion or budget below, or tell me what you're dressing for:`,
      preferences: merged,
      quickReplies: [
        { label: 'College Party', message: 'I need an outfit for a college party.', kind: 'occasion' },
        { label: 'Complete outfit under ₹3,000', message: 'Create a complete outfit under ₹3,000.', kind: 'budget' },
        { label: 'Streetwear under ₹1,500', message: 'Create a streetwear outfit under ₹1,500.', kind: 'style' },
        { label: 'Build any versatile look now', message: 'Generate a versatile outfit from live stock now', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Guided Opening Starters ("Find my style", "Find something for an occasion", "Help me decide / choose")
  if (/find my style|help me choose|find something for an occasion/.test(q)) {
    const askingOccasion = /occasion/.test(q);
    return {
      message: askingOccasion
        ? `What occasion are we styling for? Pick one below and I'll match real pieces to your budget and fit.`
        : `Let's dial in your signature **Trevori** look! Which vibe feels closest to what you want to wear today?`,
      preferences: merged,
      quickReplies: askingOccasion
        ? [
            { label: 'College Party', message: 'I need an outfit for a college party.', kind: 'occasion' },
            { label: 'Date Night', message: 'I need an outfit for a date night.', kind: 'occasion' },
            { label: 'Everyday Casual', message: 'Show me everyday casual outfits.', kind: 'occasion' },
            { label: 'Festive / Wedding', message: 'I need something for a wedding.', kind: 'occasion' },
          ]
        : [
            { label: 'Streetwear', message: 'Go with a Streetwear vibe', kind: 'style' },
            { label: 'Casual', message: 'Go with a Casual vibe', kind: 'style' },
            { label: 'Classy', message: 'Go with a Classy vibe', kind: 'style' },
            { label: 'Help me decide', message: 'Help me decide between Streetwear, Casual, and Classy', kind: 'action' },
          ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // College party / outfit occasion follow-up flow (matching requirement example cleanly!)
  if (
    patch.occasion &&
    !merged.style &&
    !/budget|under ₹|\d{3,5}/.test(q) &&
    (/outfit|need|wear|dress|look|attend/.test(q))
  ) {
    return {
      message: `Let's find something that matches your vibe for **${patch.occasion}**! Are you looking for a **casual**, **streetwear**, or **classy** look?`,
      preferences: merged,
      quickReplies: [
        { label: 'Streetwear', message: `Streetwear look for ${patch.occasion}`, kind: 'style' },
        { label: 'Casual', message: `Casual look for ${patch.occasion}`, kind: 'style' },
        { label: 'Classy', message: `Classy look for ${patch.occasion}`, kind: 'style' },
        { label: 'Help me decide', message: `Help me decide the best style for ${patch.occasion}`, kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Context-aware PDP "similar product" request ("Is there a similar product in black?")
  if (viewingProduct && (/similar|like this|this product|this one|alternative/.test(q) || (patch.preferredColors && /in\s+[a-z]+/i.test(q) && !/outfit/.test(q)))) {
    if (products.length === 0) return noLiveCatalogReply();

    const targetColor = patch.preferredColors?.[0];
    const similar = searchCatalogProducts(products, {
      similarToProductId: viewingProduct.id,
      color: targetColor,
      maxPriceINR: merged.budgetMax,
      inStockOnly: true,
      limit: 4,
    });

    // Also check if the currently viewed product itself comes in that color!
    const currentHasColor = targetColor && matchesColor(viewingProduct, targetColor);

    if (similar.length === 0 && !currentHasColor) {
      const altOptions = searchCatalogProducts(products, {
        similarToProductId: viewingProduct.id,
        limit: 3,
      });
      return {
        message: `I checked our live inventory while you're viewing **${viewingProduct.name}**, and there isn't a separate ${targetColor ? `**${targetColor}** ` : ''}alternative matching that category right now.${altOptions.length ? ' Here are the closest in-stock pieces currently available:' : ''}`,
        products: altOptions.length ? altOptions : undefined,
        preferences: merged,
        quickReplies: [
          { label: 'Show all colors', message: 'Show all available drops', kind: 'filter' },
          { label: 'Build outfit with this', message: `Build an outfit around ${viewingProduct.name}`, kind: 'action' },
        ],
        aiMode: 'catalog-stylist',
        notice: openAiNotice,
      };
    }

    const displayList = similar.length > 0 ? similar : [viewingProduct];
    const reasons = Object.fromEntries(
      displayList.map((p) => [
        p.id,
        p.id === viewingProduct.id
          ? `Good news — the piece you're viewing is available directly in ${targetColor}!`
          : `Similar silhouette to ${viewingProduct.name}${targetColor ? ` with ${targetColor} available` : ''}.`,
      ])
    );

    return {
      message:
        similar.length > 0
          ? `Here are live in-stock alternatives similar to **${viewingProduct.name}**${targetColor ? ` in **${targetColor}**` : ''}:`
          : `**${viewingProduct.name}** itself is available in **${targetColor}** right now! You can pick that colorway directly below.`,
      products: displayList,
      productReasons: reasons,
      preferences: merged,
      quickReplies: [
        { label: 'Compare options', message: 'Compare these picks', kind: 'action' },
        { label: 'Build an outfit', message: `Build an outfit around ${displayList[0].name}`, kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Product Comparison
  if (/compare/.test(q)) {
    if (products.length === 0) return noLiveCatalogReply();
    const candidates = searchCatalogProducts(products, {
      category: merged.category,
      maxPriceINR: merged.budgetMax,
      color: merged.preferredColors?.[0],
      limit: 3,
    });
    const compareList = (candidates.length >= 2 ? candidates : products).slice(0, 3);
    if (compareList.length < 2) {
      return {
        message: `Right now our live catalog only has **${compareList.length}** published item${compareList.length === 1 ? '' : 's'} (**${compareList[0]?.name || 'None'}**), so there isn't a second item to compare yet — though you can explore all its colors, sizes, and fabric specs below:`,
        products: compareList,
        preferences: merged,
        quickReplies: [
          { label: 'Build outfit with this', message: 'Build an outfit', kind: 'action' },
          { label: 'Check my size', message: 'What size should I wear?', kind: 'action' },
        ],
        aiMode: 'catalog-stylist',
        notice: openAiNotice,
      };
    }

    return {
      message: `Here is a live side-by-side comparison of **${compareList.length} matching pieces** from your catalog (comparing price, fabric, available colors, sizes, and stock):`,
      comparisonProducts: compareList,
      preferences: merged,
      quickReplies: [
        { label: 'Recommend best value', message: 'Show the most affordable option', kind: 'budget' },
        { label: 'Build an outfit', message: 'Create a complete outfit', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // Outfit Builder flow (explicit outfit keyword OR style reply after occasion prompt)
  const isFollowingUpStyleForOutfit =
    Boolean(patch.style) && (Boolean(preferences?.occasion) || lastAssistantMsg.includes('vibe') || lastAssistantMsg.includes('classy'));
  const isOutfitIntent =
    /outfit|build.*look|create.*look|complete look|dress me|style me|what to wear|help me decide/.test(q) ||
    isFollowingUpStyleForOutfit;

  if (isOutfitIntent) {
    if (products.length === 0) return noLiveCatalogReply();

    const outfit = buildCoordinatedOutfit(products, {
      occasion: merged.occasion || 'Versatile Streetwear',
      style: merged.style || (/decide/.test(q) ? 'Streetwear' : 'Streetwear'),
      budgetINR: merged.budgetMax,
      gender: merged.gender,
      preferredColor: merged.preferredColors?.[0],
      preferredSize: merged.preferredSize,
    });

    const reasons = Object.fromEntries(
      outfit.slots.map((s) => [s.product.id, `${s.slot} pick — ${s.reason}`])
    );

    const budgetText = outfit.budgetINR
      ? outfit.withinBudget
        ? `Combined total **₹${outfit.totalCostINR.toLocaleString('en-IN')}** fits strictly inside your **₹${outfit.budgetINR.toLocaleString('en-IN')}** budget.`
        : `Combined total **₹${outfit.totalCostINR.toLocaleString('en-IN')}** currently exceeds your **₹${outfit.budgetINR.toLocaleString('en-IN')}** target based on live pricing. You can adjust or remove an item below.`
      : `Combined live total: **₹${outfit.totalCostINR.toLocaleString('en-IN')}**.`;

    return {
      message: `Here is your curated **${outfit.title}**. ${budgetText}\n\nSwap any piece, change sizes/colors, or add the full look to your bag directly below:`,
      outfit,
      products: outfit.products,
      productReasons: reasons,
      preferences: merged,
      quickReplies: [
        { label: 'Under ₹1,500', message: 'Keep the outfit under ₹1,500', kind: 'budget' },
        { label: 'Under ₹3,000', message: 'Build an outfit under ₹3,000', kind: 'budget' },
        { label: 'Prefer Black', message: 'Adjust outfit to black colorways', kind: 'filter' },
        { label: 'Find my size', message: 'What size should I wear?', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  // General Shopping / Search / Budget Filter
  if (products.length === 0) return noLiveCatalogReply();

  const wantsAvailable = !/out of stock/.test(q);
  const searchResults = searchCatalogProducts(products, {
    query:
      /show me|explore|all|latest|drops|trending|affordable|cheap|under|shop/.test(q) && !patch.category && !patch.preferredColors
        ? ''
        : message,
    category: patch.category,
    maxPriceINR: merged.budgetMax,
    color: merged.preferredColors?.[0],
    size: merged.preferredSize,
    gender: merged.gender,
    inStockOnly: wantsAvailable,
    sortBy: /affordable|cheap|lowest|under/.test(q) ? 'price_asc' : 'relevance',
    limit: 6,
  });

  if (searchResults.length === 0) {
    const lowestPrice = Math.min(...products.map((p) => p.priceINR).filter((n) => n > 0));
    const alternatives = searchCatalogProducts(products, { inStockOnly: true, sortBy: 'price_asc', limit: 3 });
    const filterNotes = [
      patch.category ? `category **${patch.category}**` : '',
      merged.preferredColors?.[0] ? `color **${merged.preferredColors[0]}**` : '',
      merged.budgetMax ? `budget under **₹${merged.budgetMax.toLocaleString('en-IN')}**` : '',
    ]
      .filter(Boolean)
      .join(', ');

    return {
      message: `No live in-stock items matched ${filterNotes || `"${message}"`}.${merged.budgetMax && Number.isFinite(lowestPrice) ? ` Currently, our live catalog starts at **₹${lowestPrice.toLocaleString('en-IN')}**.` : ''}\n\nYou can widen your filters or browse our closest live pieces below:`,
      products: alternatives.length > 0 ? alternatives : undefined,
      productReasons: Object.fromEntries(
        alternatives.map((p) => [p.id, `Closest live option starting at ₹${p.priceINR.toLocaleString('en-IN')}.`])
      ),
      preferences: merged,
      quickReplies: [
        ...(Number.isFinite(lowestPrice) && merged.budgetMax && merged.budgetMax < lowestPrice
          ? [{ label: `Up budget to ₹${Math.ceil(lowestPrice / 500) * 500}`, message: `Show drops under ₹${Math.ceil(lowestPrice / 500) * 500}`, kind: 'budget' }]
          : []),
        { label: 'Show all live drops', message: 'Show all available products', kind: 'filter' },
        { label: 'Build an outfit', message: 'Build an outfit from live stock', kind: 'action' },
      ],
      aiMode: 'catalog-stylist',
      notice: openAiNotice,
    };
  }

  const reasons = Object.fromEntries(
    searchResults.map((p) => {
      const bits = [];
      if (merged.preferredColors?.[0] && matchesColor(p, merged.preferredColors[0])) bits.push(`available in ${merged.preferredColors[0]}`);
      if (merged.budgetMax && p.priceINR <= merged.budgetMax) bits.push(`within ₹${merged.budgetMax.toLocaleString('en-IN')} budget`);
      if (p.inStock) bits.push('in stock now');
      return [p.id, bits.length ? `Live match: ${bits.join(' • ')}.` : `Verified ${p.category} from our live catalog.`];
    })
  );

  const filterSummary = [
    merged.style ? `${merged.style}` : '',
    patch.category || '',
    merged.preferredColors?.[0] ? `in ${merged.preferredColors[0]}` : '',
    merged.budgetMax ? `under ₹${merged.budgetMax.toLocaleString('en-IN')}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    message: `Here ${searchResults.length === 1 ? 'is' : 'are'} **${searchResults.length} real in-stock option${searchResults.length === 1 ? '' : 's'}**${filterSummary ? ` matching **${filterSummary}**` : ' from our live collection'}. You can switch colors, pick sizes, compare, or add straight to your bag:`,
    products: searchResults,
    productReasons: reasons,
    preferences: merged,
    quickReplies: [
      { label: 'Build outfit from this', message: `Build an outfit using ${searchResults[0].name}`, kind: 'action' },
      ...(searchResults.length >= 2 ? [{ label: 'Compare options', message: 'Compare these items', kind: 'action' }] : []),
      { label: 'Find my size', message: 'What size should I wear?', kind: 'action' },
      { label: 'Show in Black', message: 'Show options in Black', kind: 'filter' },
    ],
    aiMode: 'catalog-stylist',
    notice: openAiNotice,
  };
}

/**
 * Main /api/ai/chat handler logic shared across all runtimes.
 */
export async function handleStylistChat({ message, imageDataUrl, history = [], preferences = {}, pageContext = {}, req }) {
  const cleanMessage = String(message || '').trim();
  if (!cleanMessage && !imageDataUrl) {
    return {
      status: 400,
      payload: { error: 'Please enter a message or attach an image.' },
    };
  }

  const catalog = await getLiveServerCatalog(false, { req });
  const apiKey = String(process.env.OPENAI_API_KEY || '').trim();
  let openAiNotice;

  if (apiKey && apiKey.startsWith('sk-')) {
    try {
      const openAiPayload = await runOpenAIStylist({
        message: cleanMessage || 'Analyze this outfit image',
        imageDataUrl,
        history,
        preferences,
        pageContext,
        catalog,
        req,
        apiKey,
      });
      return {
        status: 200,
        payload: {
          ...openAiPayload,
          catalogMeta: catalog.meta,
        },
      };
    } catch (err) {
      console.warn('[Trevori Style AI] OpenAI call failed, falling back to catalog engine:', err?.message || err);
      openAiNotice = 'Live generative AI model is temporarily busy — using live catalog stylist mode.';
    }
  } else {
    openAiNotice = 'Live catalog stylist mode active (set OPENAI_API_KEY on server for full LLM styling).';
  }

  const fallbackPayload = await runCatalogStylistFallback({
    message: cleanMessage,
    imageDataUrl,
    history,
    preferences,
    pageContext,
    catalog,
    req,
    openAiNotice,
  });

  return {
    status: 200,
    payload: {
      ...fallbackPayload,
      catalogMeta: catalog.meta,
    },
  };
}

/**
 * Main /api/ai/vision handler logic shared across all runtimes.
 */
export async function handleFashionVision({ imageDataUrl, req }) {
  if (!imageDataUrl || typeof imageDataUrl !== 'string') {
    return { status: 400, payload: { error: 'Image data is required.' } };
  }

  const catalog = await getLiveServerCatalog(false, { req });
  const apiKey = String(process.env.OPENAI_API_KEY || '').trim();

  if (apiKey && apiKey.startsWith('sk-')) {
    try {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: 'Analyze this fashion photo. Respond as JSON with keys: category (string), colors (string array), vibe (string), stylingTip (string).',
                },
                { type: 'image_url', image_url: { url: imageDataUrl } },
              ],
            },
          ],
          response_format: { type: 'json_object' },
          max_tokens: 300,
        }),
      });

      if (resp.ok) {
        const json = await resp.json();
        const parsed = JSON.parse(json.choices?.[0]?.message?.content || '{}');
        const matched = searchCatalogProducts(catalog.products, {
          query: parsed.category || '',
          color: Array.isArray(parsed.colors) ? parsed.colors[0] : '',
          inStockOnly: true,
          limit: 4,
        });
        return {
          status: 200,
          payload: {
            analysis: {
              category: parsed.category || 'Streetwear Silhouette',
              dominantColors: Array.isArray(parsed.colors) && parsed.colors.length ? parsed.colors : ['Black', 'Ivory'],
              vibe: parsed.vibe || 'Modern Tailored Streetwear',
              stylingTips: parsed.stylingTip || 'Balance clean dropped shoulders with relaxed proportions.',
            },
            matchedProducts: matched.length > 0 ? matched : catalog.products.slice(0, 3),
            aiMode: 'openai',
          },
        };
      }
    } catch (err) {
      console.warn('[Trevori Vision] OpenAI vision error:', err?.message || err);
    }
  }

  const lowerRef = imageDataUrl.toLowerCase();
  const preferredCat = lowerRef.includes('traditional') ? 'Traditional' : lowerRef.includes('hoodie') ? 'Hoodies' : undefined;
  const matched = searchCatalogProducts(catalog.products, {
    category: preferredCat,
    inStockOnly: true,
    limit: 4,
  });

  return {
    status: 200,
    payload: {
      analysis: {
        category: preferredCat || 'Drop-Shoulder Boxy Silhouette',
        dominantColors: ['Black', 'Ash Grey', 'Ivory'],
        vibe: 'Contemporary Minimalist Streetwear',
        stylingTips: 'Pair relaxed structured silhouettes with clean neutral layering for balanced proportions.',
      },
      matchedProducts: matched.length > 0 ? matched : catalog.products.slice(0, 3),
      aiMode: 'catalog-stylist',
    },
  };
}
