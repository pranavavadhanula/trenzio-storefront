import {
  AICartAction,
  AIMessage,
  AIOrderStatus,
  AIOutfitRecommendation,
  AIPageContext,
  AIQuickReply,
  AISizeResult,
  AIStylistPreferences,
  Product,
} from '../types';

export interface AIChatResponsePayload {
  message: string;
  products?: Product[];
  productReasons?: Record<string, string>;
  comparisonProducts?: Product[];
  outfit?: AIOutfitRecommendation;
  sizeResult?: AISizeResult;
  orderStatus?: AIOrderStatus;
  quickReplies?: AIQuickReply[];
  suggestedActions?: string[];
  preferences?: AIStylistPreferences;
  cartActions?: AICartAction[];
  aiMode?: 'openai' | 'catalog-stylist';
  notice?: string;
  catalogMeta?: {
    totalCount: number;
    shopifyCount: number;
    shopifyConfigured: boolean;
    shopifyError: string | null;
    printroveCount: number;
  };
}

export class AIClientError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = 'AIClientError';
    this.status = status;
  }
}

export interface SendChatParams {
  message: string;
  image?: string;
  history: AIMessage[];
  preferences?: AIStylistPreferences;
  pageContext?: AIPageContext;
  signal?: AbortSignal;
}

/**
 * Calls the secure backend `/api/ai/chat` route.
 * OpenAI, Shopify, and Printrove credentials remain strictly server-side.
 */
export async function sendChatMessage({
  message,
  image,
  history,
  preferences,
  pageContext,
  signal,
}: SendChatParams): Promise<AIChatResponsePayload> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      message,
      ...(image ? { image } : {}),
      history: history.slice(-10).map((h) => ({
        role: h.role,
        content: h.content,
      })),
      preferences: preferences || {},
      pageContext: pageContext || {},
    }),
  });

  const data = await res.json().catch(() => null);

  if (!res.ok || !data || typeof data.message !== 'string') {
    const errMsg =
      (data as { error?: string } | null)?.error ||
      (res.status === 429
        ? 'You are sending messages too quickly. Please wait a few seconds and retry.'
        : 'Trevori Style AI could not reach the catalog service right now. Please try again.');
    throw new AIClientError(errMsg, res.status || 500);
  }

  return data as AIChatResponsePayload;
}

/**
 * Sends a fashion inspiration photo to `/api/ai/vision` for analysis and real catalog matching.
 */
export async function uploadFashionImage(imageDataUrl: string): Promise<{
  analysis: {
    category: string;
    dominantColors: string[];
    vibe: string;
    stylingTips: string;
  };
  matchedProducts: Product[];
  aiMode?: 'openai' | 'catalog-stylist';
}> {
  const res = await fetch('/api/ai/vision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: imageDataUrl }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data || !data.analysis) {
    const errMsg =
      (data as { error?: string } | null)?.error ||
      'Unable to inspect the image right now. Please try another photo or retry.';
    throw new AIClientError(errMsg, res.status || 500);
  }

  return data;
}
