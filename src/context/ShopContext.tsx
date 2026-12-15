import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import { Product, CartItem, CurrencyCode, ShopifyCollection } from '../types';
import { CURRENCIES } from '../data/products';
import { fetchShopifyProducts } from '../services/shopify';
import { fetchPrintroveProducts, syncPrintroveCatalog } from '../services/printrove';
import { setAICatalog } from '../services/aiEngine';
import { authApi, AuthUser } from '../services/authClient';
import { createSingleFlight, isCustomerReadyShopifyProduct } from '../services/productCatalog.mjs';

interface ShopContextType {
  products: Product[];
  shopifyCollections: ShopifyCollection[];
  isLoadingProducts: boolean;
  catalogNotice: string | null;
  refreshProducts: () => Promise<void>;
  isSyncingPrintrove: boolean;
  syncPrintrove: () => Promise<{
    productsCount: number;
    designsCount: number;
    stats?: {
      newProductsCount: number;
      updatedProductsCount: number;
      unavailableProductsCount: number;
      archivedProductsCount: number;
    };
  } | null>;
  cart: CartItem[];
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
  currency: CurrencyCode;
  setCurrency: (code: CurrencyCode) => void;
  formatPrice: (priceINR: number) => string;
  addToCart: (
    product: Product,
    selectedSize: string,
    selectedColor: string,
    quantity?: number,
    explicitVariantId?: string,
    openDrawer?: boolean
  ) => void;
  removeFromCart: (cartItemId: string) => void;
  updateQuantity: (cartItemId: string, newQty: number) => void;
  clearCart: () => void;
  cartSubtotalINR: number;
  cartCount: number;
  selectedProduct: Product | null;
  setSelectedProduct: (product: Product | null) => void;
  isSizeGuideOpen: boolean;
  setIsSizeGuideOpen: (open: boolean) => void;
  
  // Wishlist
  wishlist: string[];
  toggleWishlist: (productId: string) => void;
  isWishlisted: (productId: string) => boolean;
  isWishlistOpen: boolean;
  setIsWishlistOpen: (open: boolean) => void;

  // Search
  isSearchOpen: boolean;
  setIsSearchOpen: (open: boolean) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;

  // Selected Category & Gender Filter
  selectedCategory: string;
  setSelectedCategory: (cat: string) => void;
  selectedGender: string;
  setSelectedGender: (gender: string) => void;

  // Customer Account & Authentication
  user: UserProfile | null;
  isLoggedIn: boolean;
  isAuthLoading: boolean;
  login: (data: Partial<UserProfile>) => void;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  updateProfile: (data: { name: string; phone?: string }) => Promise<UserProfile>;
}

function collectShopifyCollections(collections: unknown, products: unknown): ShopifyCollection[] {
  const byHandle = new Map<string, ShopifyCollection>();
  const add = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.handle !== 'string' || typeof item.title !== 'string') return;
    byHandle.set(item.handle, { id: item.id, handle: item.handle, title: item.title });
  };
  if (Array.isArray(collections)) collections.forEach(add);
  if (Array.isArray(products)) {
    for (const value of products) {
      if (value && typeof value === 'object') {
        const nested = (value as Record<string, unknown>).shopifyCollections;
        if (Array.isArray(nested)) nested.forEach(add);
      }
    }
  }
  return [...byHandle.values()].sort((a, b) => a.title.localeCompare(b.title));
}

export interface UserProfile {
  id?: string;
  name: string;
  email: string;
  phone?: string;
  tier: string;
  points: number;
  creditsINR: number;
  joinedDate: string;
  picture?: string;
  authProvider?: 'google' | 'apple' | 'facebook' | 'email' | 'phone';
  hasPassword?: boolean;
  role?: 'customer' | 'admin';
}

function toProfile(user: AuthUser): UserProfile {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    tier: user.tier,
    points: user.points,
    creditsINR: user.creditsINR,
    joinedDate: user.joinedDate,
    picture: user.picture,
    authProvider: user.authProvider,
    hasPassword: user.hasPassword,
    role: user.role,
  };
}

const ShopContext = createContext<ShopContextType | undefined>(undefined);

export const ShopProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [products, setProducts] = useState<Product[]>([]);
  const [shopifyCollections, setShopifyCollections] = useState<ShopifyCollection[]>([]);
  const [isLoadingProducts, setIsLoadingProducts] = useState(true);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);

  const [cart, setCart] = useState<CartItem[]>(() => {
    const saved = localStorage.getItem('trevori_cart') || localStorage.getItem('trenzio_cart');
    return saved ? JSON.parse(saved) : [];
  });

  const [wishlist, setWishlist] = useState<string[]>(() => {
    const saved = localStorage.getItem('trevori_wishlist') || localStorage.getItem('trenzio_wishlist');
    return saved ? JSON.parse(saved) : [];
  });

  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isWishlistOpen, setIsWishlistOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [currency, setCurrency] = useState<CurrencyCode>('INR'); // Default India
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [isSizeGuideOpen, setIsSizeGuideOpen] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedGender, setSelectedGender] = useState<string>('All');

  // Customer authentication state.
  // The session itself is an HttpOnly cookie; only the public profile lives in
  // React state. Nothing sensitive is written to localStorage.
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  // Monotonic counter prevents an earlier /api/auth/me check from overwriting a newer login()/logout().
  const authRevisionRef = useRef(0);

  const login = (data: Partial<UserProfile>) => {
    authRevisionRef.current += 1;
    const newUser: UserProfile = {
      id: data.id,
      name: data.name || (data.email ? data.email.split('@')[0].toUpperCase() : 'VIP Member'),
      email: data.email || '',
      phone: data.phone || '',
      tier: data.tier || 'Noir Member',
      points: data.points ?? 0,
      creditsINR: data.creditsINR ?? 0,
      joinedDate: data.joinedDate || '',
      picture: data.picture,
      authProvider: data.authProvider || 'email',
      hasPassword: data.hasPassword,
      role: data.role || 'customer',
    };
    setUser(newUser);
    setIsAuthLoading(false);
  };

  const logout = async () => {
    authRevisionRef.current += 1;
    try {
      await authApi.logout();
    } catch {
      // Clear local state even if the network call fails.
    }
    setUser(null);
  };

  const refreshSession = async () => {
    const startRevision = authRevisionRef.current;
    try {
      const sessionUser = await authApi.me();
      if (authRevisionRef.current === startRevision) {
        setUser(sessionUser ? toProfile(sessionUser) : null);
      }
    } catch {
      if (authRevisionRef.current === startRevision) {
        setUser(null);
      }
    } finally {
      if (authRevisionRef.current === startRevision) {
        setIsAuthLoading(false);
      }
    }
  };

  const updateProfile = async (data: { name: string; phone?: string }): Promise<UserProfile> => {
    const updated = await authApi.updateProfile(data);
    authRevisionRef.current += 1;
    const profile = toProfile(updated);
    setUser(profile);
    return profile;
  };

  useEffect(() => {
    refreshSession();
  }, []);

  const [isSyncingPrintrove, setIsSyncingPrintrove] = useState(false);
  const lastCatalogFetchRef = useRef(0);
  const catalogRequestRef = useRef(createSingleFlight<void>());

  const loadMergedCatalog = (silent = false, force = false): Promise<void> =>
    catalogRequestRef.current(async () => {
      if (!silent) setIsLoadingProducts(true);
      try {
        // Load the merged Printrove + Shopify catalog from the server endpoint first
        // so missing or unavailable Shopify store config degrades cleanly via Printrove
        // without firing redundant failing /api/shopify/graphql browser requests.
        try {
          const endpoint = force ? '/api/products?refresh=true' : '/api/products';
          const response = await fetch(endpoint, {
            headers: { Accept: 'application/json' },
          });
          if (response.ok) {
            const data = await response.json();
            if (Array.isArray(data?.products)) {
              lastCatalogFetchRef.current = Date.now();
              const customerProducts = data.products.filter((product: Product) =>
                product?.source !== 'shopify' || isCustomerReadyShopifyProduct(product)
              );
              setProducts(customerProducts);
              setShopifyCollections(collectShopifyCollections(data.collections, customerProducts));
              setAICatalog(customerProducts);
              const meta = data?.meta;
              if (meta?.shopifyOperational === false) {
                setCatalogNotice('The Shopify catalogue is temporarily unavailable. Please try again shortly.');
              } else if (meta?.shopifyOperational === true && Number(meta.shopifyCount) === 0 && Number(meta.shopifyRejectedCount) > 0) {
                setCatalogNotice('Shopify products need a valid INR price, product image, and available variants before they can be shown.');
              } else if (meta?.shopifyOperational === true && Number(meta.shopifyCount) === 0) {
                setCatalogNotice('No published Shopify products are available yet.');
              } else {
                setCatalogNotice(null);
              }
              return;
            }
          }
        } catch {
          // Fall through to legacy separate catalog endpoints
        }

        const [shopifyLive, printroveLive] = await Promise.all([
          fetchShopifyProducts().catch(() => []),
          fetchPrintroveProducts().catch(() => []),
        ]);

        // Merge Printrove live products with Shopify catalog, deduplicating pushed items
        const seen = new Set<string>();
        const linkedShopifyIds = new Set<string>();
        const linkedSkus = new Set<string>();
        const unique: Product[] = [];

        for (const p of printroveLive || []) {
          if (!p || !p.id || seen.has(p.id)) continue;
          seen.add(p.id);
          const spid = (p as any).shopifyProductId;
          if (spid) linkedShopifyIds.add(String(spid));
          for (const v of p.variants || []) {
            if (v.sku) linkedSkus.add(v.sku.trim().toLowerCase());
          }
          unique.push(p);
        }

        for (const p of shopifyLive || []) {
          if (!p || !p.id || seen.has(p.id) || !isCustomerReadyShopifyProduct(p)) continue;
          const matchesLinkedId = linkedShopifyIds.has(p.id);
          const matchesTag = (p.styleTags || []).some((tag) =>
            tag.toLowerCase().startsWith('printrove-product-')
          );
          const matchesSku = (p.variants || []).some(
            (v) => v.sku && linkedSkus.has(v.sku.trim().toLowerCase())
          );
          if (matchesLinkedId || matchesTag || matchesSku) continue;
          seen.add(p.id);
          unique.push(p);
        }

        lastCatalogFetchRef.current = Date.now();
        setProducts(unique);
        setShopifyCollections(collectShopifyCollections(undefined, unique));
        setAICatalog(unique);
        setCatalogNotice(unique.length ? null : 'The catalogue could not be loaded. Please try again shortly.');
      } catch {
        if (!silent) {
          setProducts([]);
          setShopifyCollections([]);
          setAICatalog([]);
        }
        setCatalogNotice('The catalogue could not be loaded. Please try again shortly.');
      } finally {
        if (!silent) setIsLoadingProducts(false);
      }
    });

  const refreshProducts = async (force = false) => {
    await loadMergedCatalog(false, force);
  };

  const syncPrintrove = async (): Promise<{
    productsCount: number;
    designsCount: number;
    stats?: {
      newProductsCount: number;
      updatedProductsCount: number;
      unavailableProductsCount: number;
      archivedProductsCount: number;
    };
  } | null> => {
    setIsSyncingPrintrove(true);
    try {
      const res = await syncPrintroveCatalog();
      if (res && Array.isArray(res.products)) {
        await refreshProducts(true);
        return {
          productsCount: res.productsCount ?? res.products.length,
          designsCount: res.designsCount ?? 0,
          stats: res.stats,
        };
      }
      return null;
    } catch (err) {
      console.error('[ShopContext] Printrove sync error:', err);
      return null;
    } finally {
      setIsSyncingPrintrove(false);
    }
  };

  useEffect(() => {
    refreshProducts();

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadMergedCatalog(true);
      }
    }, 120_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCatalogFetchRef.current >= 45_000) {
        loadMergedCatalog(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    setCart((current) => current.filter((item) =>
      item.product?.source !== 'shopify' || isCustomerReadyShopifyProduct(item.product)
    ));
  }, [products]);

  useEffect(() => {
    localStorage.setItem('trevori_cart', JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    localStorage.setItem('trevori_wishlist', JSON.stringify(wishlist));
  }, [wishlist]);

  const toggleWishlist = (productId: string) => {
    setWishlist((prev) =>
      prev.includes(productId) ? prev.filter((id) => id !== productId) : [...prev, productId]
    );
  };

  const isWishlisted = (productId: string) => wishlist.includes(productId);

  const formatPrice = (priceINR: number): string => {
    const config = CURRENCIES[currency] || CURRENCIES.INR;
    
    if (currency === 'INR') {
      return `₹${priceINR.toLocaleString('en-IN')}`;
    }

    const converted = priceINR * config.rateFromINR;
    return `${config.symbol}${converted.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })}`;
  };

  const addToCart = (
    product: Product,
    selectedSize: string,
    selectedColor: string,
    quantity = 1,
    explicitVariantId?: string,
    openDrawer = true
  ) => {
    // Find matching variant ID from product.variants
    const matchedVariant = product.variants?.find((v) => explicitVariantId && v.id === explicitVariantId) ||
      product.variants?.find(
        (v) =>
          v.size.toLowerCase() === selectedSize.toLowerCase() &&
          v.color.toLowerCase() === selectedColor.toLowerCase()
      );
    if (product.source === 'shopify' &&
      (!isCustomerReadyShopifyProduct(product) || !matchedVariant || matchedVariant.available !== true)) return;
    if (matchedVariant && matchedVariant.available === false) {
      return;
    }
    const selectedVariantId = explicitVariantId || matchedVariant?.id || product.id;

    const cartItemId = `${product.id}-${selectedSize}-${selectedColor}`;
    
    setCart((prev) => {
      const existing = prev.find((item) => item.cartItemId === cartItemId);
      if (existing) {
        return prev.map((item) =>
          item.cartItemId === cartItemId
            ? {
                ...item,
                quantity: item.quantity + quantity,
                selectedVariantId,
                templateVariantId: matchedVariant?.templateVariantId ?? item.templateVariantId,
                sku: matchedVariant?.sku ?? item.sku,
              }
            : item
        );
      }
      return [
        ...prev,
        {
          cartItemId,
          product,
          selectedSize,
          selectedColor,
          quantity,
          selectedVariantId,
          templateVariantId: matchedVariant?.templateVariantId,
          sku: matchedVariant?.sku,
        },
      ];
    });
    
    if (openDrawer) {
      setIsCartOpen(true);
    }
  };

  const removeFromCart = (cartItemId: string) => {
    setCart((prev) => prev.filter((item) => item.cartItemId !== cartItemId));
  };

  const clearCart = () => {
    setCart([]);
  };

  const updateQuantity = (cartItemId: string, newQty: number) => {
    if (newQty <= 0) {
      removeFromCart(cartItemId);
      return;
    }
    setCart((prev) =>
      prev.map((item) =>
        item.cartItemId === cartItemId ? { ...item, quantity: newQty } : item
      )
    );
  };

  const cartSubtotalINR = useMemo(() => {
    return cart.reduce((sum, item) => sum + item.product.priceINR * item.quantity, 0);
  }, [cart]);

  const cartCount = useMemo(() => {
    return cart.reduce((count, item) => count + item.quantity, 0);
  }, [cart]);

  return (
    <ShopContext.Provider
      value={{
        products,
        shopifyCollections,
        isLoadingProducts,
        catalogNotice,
        refreshProducts,
        isSyncingPrintrove,
        syncPrintrove,
        cart,
        isCartOpen,
        setIsCartOpen,
        currency,
        setCurrency,
        formatPrice,
        addToCart,
        removeFromCart,
        updateQuantity,
        clearCart,
        cartSubtotalINR,
        cartCount,
        selectedProduct,
        setSelectedProduct,
        isSizeGuideOpen,
        setIsSizeGuideOpen,
        wishlist,
        toggleWishlist,
        isWishlisted,
        isWishlistOpen,
        setIsWishlistOpen,
        isSearchOpen,
        setIsSearchOpen,
        searchQuery,
        setSearchQuery,
        selectedCategory,
        setSelectedCategory,
        selectedGender,
        setSelectedGender,
        user,
        isLoggedIn: !!user,
        isAuthLoading,
        login,
        logout,
        refreshSession,
        updateProfile,
      }}
    >
      {children}
    </ShopContext.Provider>
  );
};

export const useShop = () => {
  const context = useContext(ShopContext);
  if (!context) {
    throw new Error('useShop must be used within a ShopProvider');
  }
  return context;
};
