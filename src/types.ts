export type ProductCategory =
  | 'Oversized Tees'
  | 'T-Shirts'
  | 'Sweatshirts'
  | 'Hoodies'
  | 'Pants'
  | 'Jackets'
  | 'Traditional'
  | 'Accessories'
  | 'Footwear';

export interface ShopifyCollection {
  id: string;
  handle: string;
  title: string;
}

export interface Product {
  id: string;
  name: string;
  category: ProductCategory;
  gender: 'Men' | 'Women' | 'Unisex';
  priceINR: number;
  gsm?: number; // e.g. 240, 280, 350, 400, 450
  images: {
    primary: string;
    secondary: string;
    detail: string;
  };
  colors: {
    name: string;
    hex: string;
  }[];
  sizes: string[]; // ['S', 'M', 'L', 'XL', 'XXL'] or waist sizes
  fabric: string;
  fitDescription: string;
  modelMeasurements: string;
  isBestSeller?: boolean;
  isNewArrival?: boolean;
  inStock?: boolean;
  stockCount?: number;
  occasion?: string[]; // e.g. ['college', 'party', 'date', 'summer', 'wedding', 'streetwear']
  styleTags?: string[];
  handle?: string;
  onlineStoreUrl?: string;
  shopifyCollections?: ShopifyCollection[];
  source?: 'shopify' | 'printrove';
  printroveProductId?: number;
  printroveCatalogProductId?: number;
  printroveCategoryId?: number;
  printType?: string | null;
  basePriceCost?: number;
  printCost?: number;
  totalCost?: number;
  availableVariantCount?: number;
  totalVariantCount?: number;
  publicationStatus?: 'published' | 'draft' | 'archived';
  isComplete?: boolean;
  attentionReason?: string;
  shopifyProductId?: string;
  shopifyPushStatus?: string;
  shopifySyncError?: string;
  seoTitle?: string;
  seoDescription?: string;
  isFeatured?: boolean;
  sortOrder?: number;
  isActive?: boolean;
  discontinuedAt?: string | null;
  designIds?: number[];
  variants?: {
    id: string; // Real Variant ID
    templateVariantId?: number;
    catalogVariantId?: number;
    color: string;
    size: string;
    priceINR?: number;
    costINR?: number;
    available?: boolean;
    restockDate?: string | null;
    quantityAvailable?: number | null;
    mockupFront?: string;
    mockupBack?: string;
    sku?: string;
  }[];
}

export interface CartItem {
  cartItemId: string;
  product: Product;
  selectedSize: string;
  selectedColor: string;
  quantity: number;
  selectedVariantId?: string;
  templateVariantId?: number;
  sku?: string;
}

export type CurrencyCode = 'INR' | 'USD' | 'EUR' | 'GBP' | 'AED';

export interface CurrencyConfig {
  code: CurrencyCode;
  symbol: string;
  rateFromINR: number;
  countryName: string;
}

// AI Assistant Types
export type AIMessageRole = 'user' | 'assistant' | 'system';

export interface AIStylistPreferences {
  occasion?: string;
  style?: string;
  budgetMax?: number;
  preferredColors?: string[];
  preferredSize?: string;
  gender?: 'Men' | 'Women' | 'Unisex';
  category?: string;
}

export interface AIQuickReply {
  label: string;
  message: string;
  kind?: 'style' | 'budget' | 'occasion' | 'action' | 'filter';
}

export interface AIOutfitSlot {
  slot: string; // e.g. 'Top', 'Bottom', 'Layer', 'Accessory'
  product: Product;
  reason?: string;
  selectedSize: string;
  selectedColor: string;
  alternatives: Product[];
}

export interface AIOutfitRecommendation {
  id: string;
  title: string;
  occasion: string;
  style?: string;
  budgetINR?: number;
  withinBudget?: boolean;
  totalCostINR: number;
  description: string;
  styleAdvice: string;
  products: Product[];
  slots?: AIOutfitSlot[];
}

export interface AISizeResult {
  recommendedSize: string;
  category: string;
  fitType: 'Oversized Fit' | 'Regular Tailored' | 'Slim Fit';
  confidenceScore: number;
  notes: string;
  suggestedMeasurements: {
    chest?: string;
    waist?: string;
    length?: string;
  };
}

export interface AIOrderStatus {
  orderId: string;
  customerName: string;
  email: string;
  status: 'Processing' | 'Quality Check' | 'Dispatched' | 'In Transit' | 'Out for Delivery' | 'Delivered' | 'Cancelled';
  carrier: string;
  trackingNumber: string;
  trackingUrl?: string;
  orderDate: string;
  estimatedDelivery: string;
  currentLocation: string;
  items: {
    productId: string;
    productName: string;
    size: string;
    color: string;
    quantity: number;
    priceINR: number;
    image: string;
  }[];
  totalAmountINR: number;
  shippingAddress: string;
}

export interface AICartAction {
  product: Product;
  size: string;
  color: string;
  quantity: number;
}

export interface AIPageContext {
  pathname: string;
  viewingProductId?: string;
  cartCount?: number;
  cartSubtotalINR?: number;
}

export interface AIMessage {
  id: string;
  role: AIMessageRole;
  content: string;
  timestamp: number;
  products?: Product[];
  productReasons?: Record<string, string>;
  comparisonProducts?: Product[];
  outfit?: AIOutfitRecommendation;
  sizeResult?: AISizeResult;
  orderStatus?: AIOrderStatus;
  imageUrl?: string;
  imageAnalysis?: {
    category: string;
    dominantColors: string[];
    vibe: string;
    stylingTips: string;
  };
  suggestedActions?: string[];
  quickReplies?: AIQuickReply[];
  preferences?: AIStylistPreferences;
  cartActions?: AICartAction[];
  aiMode?: 'openai' | 'catalog-stylist';
  notice?: string;
  isError?: boolean;
  retryPrompt?: string;
  isLoading?: boolean;
}
