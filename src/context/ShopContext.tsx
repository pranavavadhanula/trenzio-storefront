import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import { Product, CartItem, CurrencyCode } from '../types';
import { CURRENCIES } from '../data/products';
import { fetchShopifyProducts } from '../services/shopify';
import { fetchPrintroveProducts, syncPrintroveCatalog } from '../services/printrove';
import { setAICatalog } from '../services/aiEngine';
import { authApi, AuthUser } from '../services/authClient';

interface ShopContextType {
  products: Product[];
  isLoadingProducts: boolean;
  refreshProducts: () => Promise<void>;
  isSyncingPrintrove: boolean;
  syncPrintrove: () => Promise<{ productsCount: number; designsCount: number } | null>;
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
    explicitVariantId?: string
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
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);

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

  const login = (data: Partial<UserProfile>) => {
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
  };

  const logout = async () => {
    try {
      await authApi.logout();
    } catch {
      // Clear local state even if the network call fails.
    }
    setUser(null);
  };

  const refreshSession = async () => {
    try {
      const sessionUser = await authApi.me();
      setUser(sessionUser ? toProfile(sessionUser) : null);
    } catch {
      setUser(null);
    } finally {
      setIsAuthLoading(false);
    }
  };

  const updateProfile = async (data: { name: string; phone?: string }): Promise<UserProfile> => {
    const updated = await authApi.updateProfile(data);
    const profile = toProfile(updated);
    setUser(profile);
    return profile;
  };

  useEffect(() => {
    refreshSession();
  }, []);

  const [isSyncingPrintrove, setIsSyncingPrintrove] = useState(false);

  const refreshProducts = async () => {
    setIsLoadingProducts(true);
    try {
      const [shopifyLive, printroveLive] = await Promise.all([
        fetchShopifyProducts().catch(() => []),
        fetchPrintroveProducts().catch(() => []),
      ]);

      // Merge Printrove live products & designs with Shopify catalog
      // Printrove items are positioned at the beginning as flagship drops
      const merged = [...(printroveLive || []), ...(shopifyLive || [])];
      const seen = new Set<string>();
      const unique = merged.filter((p) => {
        if (!p || !p.id || seen.has(p.id)) return false;
        seen.add(p.id);
        return true;
      });

      setProducts(unique);
      setAICatalog(unique);
    } catch {
      setProducts([]);
      setAICatalog([]);
    } finally {
      setIsLoadingProducts(false);
    }
  };

  const syncPrintrove = async (): Promise<{ productsCount: number; designsCount: number } | null> => {
    setIsSyncingPrintrove(true);
    try {
      const res = await syncPrintroveCatalog();
      if (res && Array.isArray(res.products)) {
        await refreshProducts();
        return {
          productsCount: res.productsCount ?? res.products.length,
          designsCount: res.designsCount ?? 0,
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
  }, []);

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
    explicitVariantId?: string
  ) => {
    // Find matching variant ID from product.variants
    const matchedVariant = product.variants?.find(
      (v) =>
        v.size.toLowerCase() === selectedSize.toLowerCase() &&
        v.color.toLowerCase() === selectedColor.toLowerCase()
    );
    const selectedVariantId = explicitVariantId || matchedVariant?.id || product.id;

    const cartItemId = `${product.id}-${selectedSize}-${selectedColor}`;
    
    setCart((prev) => {
      const existing = prev.find((item) => item.cartItemId === cartItemId);
      if (existing) {
        return prev.map((item) =>
          item.cartItemId === cartItemId
            ? { ...item, quantity: item.quantity + quantity, selectedVariantId }
            : item
        );
      }
      return [
        ...prev,
        { cartItemId, product, selectedSize, selectedColor, quantity, selectedVariantId },
      ];
    });
    
    setIsCartOpen(true);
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
        isLoadingProducts,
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
