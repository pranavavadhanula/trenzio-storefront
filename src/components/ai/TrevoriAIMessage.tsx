import React from 'react';
import { AIMessage, AIOutfitRecommendation, Product } from '../../types';
import { TrevoriProductCarousel } from './TrevoriProductCarousel';
import { TrevoriOutfitBuilderCard } from './TrevoriOutfitBuilderCard';
import { TrevoriCompareCard } from './TrevoriCompareCard';
import { TrevoriBrandAvatar } from './TrevoriBrandAvatar';
import { useShop } from '../../context/ShopContext';
import {
  User,
  Truck,
  Ruler,
  ArrowRight,
  ExternalLink,
  AlertCircle,
  RotateCw,
} from 'lucide-react';

interface TrevoriAIMessageProps {
  message: AIMessage;
  isLoading?: boolean;
  onSelectAction?: (actionText: string) => void;
  onRetry?: (retryPrompt: string) => void;
  onUpdateOutfit?: (messageId: string, nextOutfit: AIOutfitRecommendation) => void;
  onViewProduct?: (product: Product) => void;
}

/**
 * Safely renders inline **bold** and *italic* markdown as React nodes (no dangerouslySetInnerHTML).
 */
function renderInlineMarkdown(line: string, isUser: boolean): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className={isUser ? 'font-bold text-white' : 'font-bold text-[#171717]'}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className={isUser ? 'italic text-slate-200' : 'italic text-[#706B64]'}>
          {token.slice(1, -1)}
        </em>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

export const TrevoriAIMessage: React.FC<TrevoriAIMessageProps> = ({
  message,
  isLoading = false,
  onSelectAction,
  onRetry,
  onUpdateOutfit,
  onViewProduct,
}) => {
  const { formatPrice } = useShop();
  const isUser = message.role === 'user';

  const renderFormattedText = (text: string) => {
    const lines = text.split('\n');
    return lines.map((line, idx) => {
      if (line.startsWith('### ')) {
        return (
          <h4 key={idx} className="font-sans font-bold text-xs sm:text-sm text-[#171717] mt-1.5 mb-1">
            {line.replace('### ', '')}
          </h4>
        );
      }
      if (line.startsWith('• ') || line.startsWith('- ')) {
        return (
          <div key={idx} className="flex items-start gap-1.5 my-0.5 text-xs sm:text-[13px] leading-relaxed">
            <span className="text-[#2563EB] font-bold mt-0.5">•</span>
            <span>{renderInlineMarkdown(line.slice(2), isUser)}</span>
          </div>
        );
      }
      if (!line.trim()) {
        return <div key={idx} className="h-1.5" />;
      }
      return (
        <p key={idx} className="my-1 text-xs sm:text-[13px] leading-relaxed">
          {renderInlineMarkdown(line, isUser)}
        </p>
      );
    });
  };

  const replyPills =
    message.quickReplies && message.quickReplies.length > 0
      ? message.quickReplies
      : (message.suggestedActions || []).map((label) => ({ label, message: label, kind: 'action' as const }));

  return (
    <div className={`flex items-start gap-2.5 my-3 min-w-0 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
      {/* Avatar */}
      {isUser ? (
        <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#171717] text-white border border-slate-700 flex items-center justify-center shrink-0 shadow-sm">
          <User className="w-3.5 h-3.5 text-slate-200" />
        </div>
      ) : (
        <TrevoriBrandAvatar size="sm" />
      )}

      {/* Message Content Column */}
      <div className={`flex flex-col min-w-0 max-w-[88%] sm:max-w-[85%] ${isUser ? 'items-end' : 'items-start'}`}>
        {message.imageUrl && (
          <div className="mb-1.5 rounded-xl overflow-hidden border border-[#DDD8CE] max-w-[180px] shadow-sm">
            <img src={message.imageUrl} alt="Uploaded fashion reference" className="w-full h-auto object-cover" />
          </div>
        )}

        {/* Message Bubble */}
        <div
          className={`px-3.5 py-2.5 rounded-2xl text-xs sm:text-[13px] font-sans max-w-full break-words ${
            isUser
              ? 'bg-[#171717] text-white rounded-tr-sm shadow-sm'
              : message.isError
              ? 'bg-rose-50 text-rose-900 border border-rose-200 rounded-tl-sm shadow-sm'
              : 'bg-white text-[#171717] border border-[#DDD8CE] rounded-tl-sm shadow-[0_2px_10px_rgba(0,0,0,0.03)]'
          }`}
        >
          {message.isError && (
            <div className="flex items-center gap-1.5 font-semibold text-rose-700 mb-1 text-xs">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Connection issue</span>
            </div>
          )}

          {renderFormattedText(message.content)}

          {message.isError && message.retryPrompt && onRetry && (
            <button
              type="button"
              disabled={isLoading}
              onClick={() => onRetry(message.retryPrompt!)}
              className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              <RotateCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          )}
        </div>

        {/* Interactive Outfit Builder */}
        {message.outfit && onUpdateOutfit && (
          <TrevoriOutfitBuilderCard
            outfit={message.outfit}
            onUpdateOutfit={(nextOutfit) => onUpdateOutfit(message.id, nextOutfit)}
            onViewProduct={onViewProduct}
          />
        )}

        {/* Side-by-Side Comparison */}
        {message.comparisonProducts && message.comparisonProducts.length >= 2 && (
          <TrevoriCompareCard
            products={message.comparisonProducts}
            onViewProduct={onViewProduct}
          />
        )}

        {/* Product Recommendations Carousel (skip duplicating if outfit already lists slots cleanly) */}
        {message.products && message.products.length > 0 && !message.outfit && (
          <TrevoriProductCarousel
            products={message.products}
            title="Live Catalog Picks"
            productReasons={message.productReasons}
            onViewProduct={onViewProduct}
          />
        )}

        {/* Order Tracking Card */}
        {message.orderStatus && (
          <div className="mt-2.5 w-full bg-white border border-blue-200/90 rounded-2xl p-3.5 shadow-sm">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Truck className="w-4 h-4 text-[#2563EB]" />
                <span className="font-mono text-xs font-bold text-[#171717]">
                  Order #{message.orderStatus.orderId}
                </span>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-blue-50 text-[10px] font-bold text-[#2563EB] uppercase tracking-wider">
                {message.orderStatus.status}
              </span>
            </div>

            <div className="my-2.5 space-y-1.5 text-xs">
              <div className="flex items-center justify-between text-[#706B64]">
                <span>Courier:</span>
                <strong className="text-[#171717] font-medium">{message.orderStatus.carrier}</strong>
              </div>
              <div className="flex items-center justify-between text-[#706B64]">
                <span>Tracking:</span>
                <span className="font-mono font-bold text-[#2563EB]">{message.orderStatus.trackingNumber}</span>
              </div>
              <div className="flex items-center justify-between text-[#706B64]">
                <span>Estimated Arrival:</span>
                <strong className="text-emerald-700 font-semibold">{message.orderStatus.estimatedDelivery}</strong>
              </div>
            </div>

            {message.orderStatus.trackingUrl && (
              <a
                href={message.orderStatus.trackingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 py-1.5 px-3 rounded-xl bg-slate-100 hover:bg-blue-50 text-[#2563EB] text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>Live Carrier Tracking</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}

        {/* Size Recommendation Badge */}
        {message.sizeResult && (
          <div className="mt-2 w-full bg-white border border-[#DDD8CE] rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Ruler className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
              <span className="text-[#706B64] font-semibold text-[11px] uppercase tracking-wider truncate">
                {message.sizeResult.category}
              </span>
            </div>
            <span className="px-2.5 py-0.5 rounded-md bg-[#171717] text-white font-semibold text-xs shrink-0">
              Size {message.sizeResult.recommendedSize} &bull; {message.sizeResult.fitType}
            </span>
          </div>
        )}

        {/* Interactive Quick-Reply Buttons */}
        {replyPills.length > 0 && !isUser && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 max-w-full">
            {replyPills.map((pill, idx) => (
              <button
                key={`${pill.label}-${idx}`}
                type="button"
                disabled={isLoading}
                onClick={() => onSelectAction?.(pill.message)}
                className="min-h-[34px] py-1.5 px-3 rounded-full bg-white hover:bg-[#EFF6FF] border border-[#DDD8CE] hover:border-[#2563EB] text-[11px] sm:text-xs font-sans font-medium text-[#171717] hover:text-[#2563EB] transition-all shadow-xs cursor-pointer flex items-center gap-1.5 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{pill.label}</span>
                <ArrowRight className="w-3 h-3 opacity-60 shrink-0" />
              </button>
            ))}
          </div>
        )}

        <span className="text-[9px] text-[#706B64] mt-1 px-1">
          {new Date(message.timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>
    </div>
  );
};
