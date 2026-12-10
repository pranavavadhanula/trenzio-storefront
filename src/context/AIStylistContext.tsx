import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AIMessage,
  AIOutfitRecommendation,
  AIPageContext,
  AIQuickReply,
  AIStylistPreferences,
  Product,
} from '../types';
import { sendChatMessage } from '../services/aiClient';
import { useShop } from './ShopContext';

const HISTORY_STORAGE_KEY = 'trevori_style_ai_history_v2';
const PREFS_STORAGE_KEY = 'trevori_style_ai_prefs_v2';

export const WELCOME_QUICK_REPLIES: AIQuickReply[] = [
  { label: 'Find my style', message: 'Find my style', kind: 'style' },
  { label: 'Build an outfit', message: 'Build an outfit', kind: 'action' },
  { label: 'Shop under ₹1,000', message: 'Shop under ₹1,000', kind: 'budget' },
  { label: 'Find something for an occasion', message: 'Find something for an occasion', kind: 'occasion' },
  { label: 'Help me choose', message: 'Help me choose', kind: 'action' },
];

export function createWelcomeMessage(): AIMessage {
  return {
    id: `msg-welcome-${Date.now()}`,
    role: 'assistant',
    content: `Hey! Welcome to **Trevori**. Let's find your next favorite look.\n\nTell me the occasion, your style vibe, or a budget — I'll recommend real pieces from our live catalog, build customizable outfits, compare fits, or help you pick the right size.`,
    timestamp: Date.now(),
    quickReplies: WELCOME_QUICK_REPLIES,
  };
}

interface AIStylistContextType {
  isOpen: boolean;
  isExpanded: boolean;
  openWidget: (promptToSend?: string) => void;
  closeWidget: () => void;
  minimizeWidget: () => void;
  toggleWidget: () => void;
  toggleExpand: () => void;
  messages: AIMessage[];
  preferences: AIStylistPreferences;
  removePreference: (key: keyof AIStylistPreferences) => void;
  clearPreferences: () => void;
  resetConversation: () => void;
  isLoading: boolean;
  sendMessage: (text: string, imageAttachment?: string) => Promise<void>;
  retryMessage: (retryPrompt: string) => Promise<void>;
  updateOutfitInMessage: (messageId: string, nextOutfit: AIOutfitRecommendation) => void;
  compareProducts: Product[];
  toggleCompareProduct: (product: Product) => void;
  removeCompareProduct: (productId: string) => void;
  clearCompare: () => void;
  isComparing: (productId: string) => boolean;
  viewingProduct: Product | null;
  pageContext: AIPageContext;
}

const AIStylistContext = createContext<AIStylistContextType | undefined>(undefined);

export const AIStylistProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const { products, cartCount, cartSubtotalINR, addToCart } = useShop();

  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  const [messages, setMessages] = useState<AIMessage[]>(() => {
    try {
      const saved = sessionStorage.getItem(HISTORY_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      /* ignore storage errors */
    }
    return [createWelcomeMessage()];
  });

  const [preferences, setPreferences] = useState<AIStylistPreferences>(() => {
    try {
      const saved = sessionStorage.getItem(PREFS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {
      /* ignore storage errors */
    }
    return {};
  });

  const [compareProducts, setCompareProducts] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const messagesRef = useRef<AIMessage[]>(messages);
  const prefsRef = useRef<AIStylistPreferences>(preferences);
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const addedActionKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    messagesRef.current = messages;
    try {
      // Omit raw giant base64 image strings when caching history in sessionStorage
      const slim = messages.slice(-25).map((m) => ({
        ...m,
        imageUrl: m.imageUrl && m.imageUrl.length > 8000 ? undefined : m.imageUrl,
      }));
      sessionStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(slim));
    } catch {
      /* ignore quota limits */
    }
  }, [messages]);

  useEffect(() => {
    prefsRef.current = preferences;
    try {
      sessionStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      /* ignore */
    }
  }, [preferences]);

  // Clean up any older client-side API key storage from previous versions
  useEffect(() => {
    try {
      localStorage.removeItem('trevori_openai_api_key');
    } catch {
      /* ignore */
    }
  }, []);

  // Derive active viewing product whenever customer browses /products/:id
  const viewingProduct = useMemo(() => {
    const match = location.pathname.match(/^\/products?\/(.+)$/);
    if (!match || !products.length) return null;
    let decoded = match[1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      /* keep raw */
    }
    return products.find((p) => p.id === decoded || p.handle === decoded) || null;
  }, [location.pathname, products]);

  const pageContext: AIPageContext = useMemo(
    () => ({
      pathname: location.pathname,
      viewingProductId: viewingProduct?.id,
      cartCount,
      cartSubtotalINR,
    }),
    [location.pathname, viewingProduct?.id, cartCount, cartSubtotalINR]
  );

  const sendMessage = useCallback(
    async (text: string, imageAttachment?: string) => {
      const cleanText = text.trim();
      if ((!cleanText && !imageAttachment) || inFlightRef.current) return;

      inFlightRef.current = true;
      setIsLoading(true);

      const userMsg: AIMessage = {
        id: `msg-user-${Date.now()}`,
        role: 'user',
        content: cleanText || 'Analyze this outfit inspiration',
        imageUrl: imageAttachment,
        timestamp: Date.now(),
      };

      const historySnapshot = messagesRef.current.filter((m) => !m.isError);
      setMessages((prev) => [...prev, userMsg]);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await sendChatMessage({
          message: cleanText || 'Analyze this fashion photo and match live inventory',
          image: imageAttachment,
          history: historySnapshot,
          preferences: prefsRef.current,
          pageContext,
          signal: controller.signal,
        });

        if (res.preferences) {
          setPreferences(res.preferences);
        }

        if (Array.isArray(res.cartActions) && res.cartActions.length > 0) {
          res.cartActions.forEach((act) => {
            const actionKey = `${userMsg.id}:${act.product.id}:${act.size}:${act.color}`;
            if (!addedActionKeysRef.current.has(actionKey)) {
              addedActionKeysRef.current.add(actionKey);
              addToCart(act.product, act.size, act.color, act.quantity, undefined, false);
            }
          });
        }

        const assistantMsg: AIMessage = {
          id: `msg-ai-${Date.now()}`,
          role: 'assistant',
          content: res.message,
          products: res.products,
          productReasons: res.productReasons,
          comparisonProducts: res.comparisonProducts,
          outfit: res.outfit,
          sizeResult: res.sizeResult,
          orderStatus: res.orderStatus,
          quickReplies: res.quickReplies,
          suggestedActions: res.suggestedActions,
          preferences: res.preferences,
          cartActions: res.cartActions,
          aiMode: res.aiMode,
          notice: res.notice,
          timestamp: Date.now(),
        };

        setMessages((prev) => [...prev, assistantMsg]);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        const messageText =
          err?.message ||
          'I could not connect to the Trevori Style AI service right now. Check your connection and retry.';
        const errorMsg: AIMessage = {
          id: `msg-err-${Date.now()}`,
          role: 'assistant',
          content: messageText,
          isError: true,
          retryPrompt: cleanText || 'Analyze this outfit inspiration',
          quickReplies: [
            { label: 'Retry request', message: cleanText || 'Try again', kind: 'action' },
            { label: 'Browse live drops', message: 'Show all available products', kind: 'filter' },
          ],
          timestamp: Date.now(),
        };
        setMessages((prev) => [...prev, errorMsg]);
      } finally {
        inFlightRef.current = false;
        abortRef.current = null;
        setIsLoading(false);
      }
    },
    [addToCart, pageContext]
  );

  const retryMessage = useCallback(
    async (retryPrompt: string) => {
      if (inFlightRef.current) return;
      await sendMessage(retryPrompt);
    },
    [sendMessage]
  );

  const updateOutfitInMessage = useCallback((messageId: string, nextOutfit: AIOutfitRecommendation) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? {
              ...m,
              outfit: nextOutfit,
              products: nextOutfit.products,
            }
          : m
      )
    );
  }, []);

  const removePreference = useCallback((key: keyof AIStylistPreferences) => {
    setPreferences((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const clearPreferences = useCallback(() => {
    setPreferences({});
  }, []);

  const resetConversation = useCallback(() => {
    abortRef.current?.abort();
    inFlightRef.current = false;
    setIsLoading(false);
    setPreferences({});
    setCompareProducts([]);
    setMessages([createWelcomeMessage()]);
  }, []);

  const toggleCompareProduct = useCallback((product: Product) => {
    setCompareProducts((prev) => {
      const exists = prev.some((p) => p.id === product.id);
      if (exists) return prev.filter((p) => p.id !== product.id);
      return [...prev, product].slice(-3);
    });
  }, []);

  const removeCompareProduct = useCallback((productId: string) => {
    setCompareProducts((prev) => prev.filter((p) => p.id !== productId));
  }, []);

  const clearCompare = useCallback(() => setCompareProducts([]), []);

  const isComparing = useCallback(
    (productId: string) => compareProducts.some((p) => p.id === productId),
    [compareProducts]
  );

  const openWidget = useCallback(
    (promptToSend?: string) => {
      setIsOpen(true);
      if (promptToSend) {
        setTimeout(() => {
          sendMessage(promptToSend);
        }, 60);
      }
    },
    [sendMessage]
  );

  const closeWidget = useCallback(() => setIsOpen(false), []);
  const minimizeWidget = useCallback(() => {
    setIsOpen(false);
    setIsExpanded(false);
  }, []);
  const toggleWidget = useCallback(() => setIsOpen((v) => !v), []);
  const toggleExpand = useCallback(() => setIsExpanded((v) => !v), []);

  return (
    <AIStylistContext.Provider
      value={{
        isOpen,
        isExpanded,
        openWidget,
        closeWidget,
        minimizeWidget,
        toggleWidget,
        toggleExpand,
        messages,
        preferences,
        removePreference,
        clearPreferences,
        resetConversation,
        isLoading,
        sendMessage,
        retryMessage,
        updateOutfitInMessage,
        compareProducts,
        toggleCompareProduct,
        removeCompareProduct,
        clearCompare,
        isComparing,
        viewingProduct,
        pageContext,
      }}
    >
      {children}
    </AIStylistContext.Provider>
  );
};

export function useAIStylist() {
  const ctx = useContext(AIStylistContext);
  if (!ctx) {
    throw new Error('useAIStylist must be used inside AIStylistProvider');
  }
  return ctx;
}
