import React, { useEffect, useRef, useState } from 'react';
import { AIStylistPreferences, Product } from '../../types';
import { useAIStylist } from '../../context/AIStylistContext';
import { TrevoriAIMessage } from './TrevoriAIMessage';
import { TrevoriChatInput } from './TrevoriChatInput';
import { TrevoriTypingIndicator } from './TrevoriTypingIndicator';
import { TrevoriCompareCard } from './TrevoriCompareCard';
import { RotateCcw, Sparkles, X, GitCompare } from 'lucide-react';

interface TrevoriAIChatProps {
  onViewProduct?: (product: Product) => void;
  showInlineResetBar?: boolean;
}

export const TrevoriAIChat: React.FC<TrevoriAIChatProps> = ({
  onViewProduct,
  showInlineResetBar = false,
}) => {
  const {
    messages,
    preferences,
    removePreference,
    resetConversation,
    isLoading,
    sendMessage,
    retryMessage,
    updateOutfitInMessage,
    compareProducts,
    clearCompare,
    viewingProduct,
  } = useAIStylist();

  const [isCompareTrayExpanded, setIsCompareTrayExpanded] = useState(false);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  const prefEntries: Array<{ key: keyof AIStylistPreferences; label: string }> = [];
  if (preferences.occasion) prefEntries.push({ key: 'occasion', label: `Occasion: ${preferences.occasion}` });
  if (preferences.style) prefEntries.push({ key: 'style', label: `Style: ${preferences.style}` });
  if (preferences.budgetMax) prefEntries.push({ key: 'budgetMax', label: `Budget: ≤ ₹${preferences.budgetMax.toLocaleString('en-IN')}` });
  if (preferences.preferredColors?.length) prefEntries.push({ key: 'preferredColors', label: `Color: ${preferences.preferredColors.join(', ')}` });
  if (preferences.preferredSize) prefEntries.push({ key: 'preferredSize', label: `Size: ${preferences.preferredSize}` });
  if (preferences.gender && preferences.gender !== 'Unisex') prefEntries.push({ key: 'gender', label: preferences.gender });

  return (
    <div className="flex flex-col h-full min-h-0 w-full min-w-0 bg-[#FBF9F5] overflow-hidden relative">
      {/* Optional Top Utility Strip for Studio Page */}
      {showInlineResetBar && (
        <div className="shrink-0 px-4 py-2.5 bg-white border-b border-[#DDD8CE] flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#171717]">
            <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Trevori Style AI Session</span>
          </div>
          <button
            type="button"
            onClick={resetConversation}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#DDD8CE] hover:border-[#2563EB] text-[11px] font-medium text-[#706B64] hover:text-[#2563EB] transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>New Chat</span>
          </button>
        </div>
      )}

      {/* Active PDP Product Awareness Banner */}
      {viewingProduct && (
        <div className="shrink-0 px-3.5 py-2 bg-[#EFF6FF] border-b border-blue-200/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <img
              src={viewingProduct.images.primary}
              alt={viewingProduct.name}
              className="w-7 h-7 rounded-md object-cover border border-blue-200 shrink-0"
            />
            <div className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider font-semibold text-[#2563EB] block leading-none">
                Currently Viewing
              </span>
              <span className="text-xs font-semibold text-[#171717] truncate block">
                {viewingProduct.name}
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => sendMessage('Is there a similar product in black?')}
            className="shrink-0 px-2.5 py-1 rounded-full bg-white hover:bg-blue-100 border border-blue-300 text-[11px] font-semibold text-[#2563EB] cursor-pointer transition-colors disabled:opacity-50"
          >
            Similar in black?
          </button>
        </div>
      )}

      {/* Remembered Session Preferences Strip */}
      {prefEntries.length > 0 && (
        <div className="shrink-0 px-3.5 py-2 bg-white/90 border-b border-[#DDD8CE]/70 flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold shrink-0 mr-1">
            Preferences:
          </span>
          {prefEntries.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => removePreference(item.key)}
              title="Remove preference"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-blue-200 text-[10px] font-semibold text-[#1D4ED8] hover:bg-blue-100 shrink-0 cursor-pointer"
            >
              <span>{item.label}</span>
              <X className="w-2.5 h-2.5" />
            </button>
          ))}
        </div>
      )}

      {/* Scrollable Messages Thread */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-4 py-3 space-y-1">
        {messages.map((msg) => (
          <TrevoriAIMessage
            key={msg.id}
            message={msg}
            isLoading={isLoading}
            onSelectAction={(actionText) => sendMessage(actionText)}
            onRetry={retryMessage}
            onUpdateOutfit={updateOutfitInMessage}
            onViewProduct={onViewProduct}
          />
        ))}

        {isLoading && <TrevoriTypingIndicator />}

        {isCompareTrayExpanded && compareProducts.length >= 2 && (
          <TrevoriCompareCard
            products={compareProducts}
            title="Your Selected Comparison"
            onDismiss={() => setIsCompareTrayExpanded(false)}
            onViewProduct={onViewProduct}
          />
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Live Multi-Item Compare Pill Bar */}
      {compareProducts.length > 0 && (
        <div className="shrink-0 px-3.5 py-2 bg-white border-t border-blue-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-[#171717] min-w-0">
            <GitCompare className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
            <span className="truncate font-medium">
              {compareProducts.length === 1
                ? `1 item selected for compare (${compareProducts[0].name})`
                : `${compareProducts.length} items ready to compare`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {compareProducts.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  setIsCompareTrayExpanded((v) => !v);
                  setTimeout(() => scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
                }}
                className="px-2.5 py-1 rounded-lg bg-[#2563EB] text-white text-[11px] font-semibold cursor-pointer"
              >
                {isCompareTrayExpanded ? 'Hide Compare' : 'Compare Now'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setIsCompareTrayExpanded(false);
                clearCompare();
              }}
              className="px-2 py-1 rounded-lg text-[11px] text-[#706B64] hover:text-[#171717] cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Touch & Mobile-Keyboard Safe Input */}
      <TrevoriChatInput onSendMessage={sendMessage} isLoading={isLoading} />
    </div>
  );
};
