import React, { useMemo, useState } from 'react';
import { AIOutfitRecommendation, AIOutfitSlot, Product } from '../../types';
import { useShop } from '../../context/ShopContext';
import { getProductRoutePath } from '../../services/productCatalog.mjs';
import { Link } from 'react-router-dom';
import {
  Sparkles,
  ShoppingBag,
  RefreshCw,
  Trash2,
  Check,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

interface TrevoriOutfitBuilderCardProps {
  outfit: AIOutfitRecommendation;
  onUpdateOutfit: (next: AIOutfitRecommendation) => void;
  onViewProduct?: (product: Product) => void;
}

export const TrevoriOutfitBuilderCard: React.FC<TrevoriOutfitBuilderCardProps> = ({
  outfit,
  onUpdateOutfit,
  onViewProduct,
}) => {
  const { products: allLiveProducts, addToCart, setIsCartOpen, formatPrice } = useShop();

  // Derive editable slots even if legacy message only passed outfit.products
  const slots: AIOutfitSlot[] = useMemo(() => {
    if (outfit.slots && outfit.slots.length > 0) return outfit.slots;
    return (outfit.products || []).map((p, idx) => ({
      slot: idx === 0 ? 'Top' : idx === 1 ? 'Bottom' : 'Accent',
      product: p,
      selectedSize: p.sizes?.[0] || 'M',
      selectedColor: p.colors?.[0]?.name || 'Default',
      alternatives: allLiveProducts.filter((cand) => cand.id !== p.id && cand.inStock !== false).slice(0, 4),
    }));
  }, [outfit, allLiveProducts]);

  const [replacingIndex, setReplacingIndex] = useState<number | null>(null);
  const [addedOutfit, setAddedOutfit] = useState(false);

  const liveTotal = useMemo(
    () => slots.reduce((sum, s) => sum + Number(s.product?.priceINR || 0), 0),
    [slots]
  );

  const budgetINR = outfit.budgetINR;
  const withinBudget = budgetINR ? liveTotal <= budgetINR : true;

  const commitSlots = (nextSlots: AIOutfitSlot[]) => {
    const nextProducts = nextSlots.map((s) => s.product);
    const nextTotal = nextProducts.reduce((sum, p) => sum + Number(p.priceINR || 0), 0);
    onUpdateOutfit({
      ...outfit,
      products: nextProducts,
      slots: nextSlots,
      totalCostINR: nextTotal,
      withinBudget: outfit.budgetINR ? nextTotal <= outfit.budgetINR : true,
    });
  };

  const handleVariantChange = (idx: number, field: 'selectedSize' | 'selectedColor', value: string) => {
    const next = slots.map((s, i) => (i === idx ? { ...s, [field]: value } : s));
    commitSlots(next);
  };

  const handleRemoveSlot = (idx: number) => {
    setReplacingIndex(null);
    const next = slots.filter((_, i) => i !== idx);
    commitSlots(next);
  };

  const handleReplaceSlot = (idx: number, replacement: Product) => {
    const currentIds = new Set(slots.map((s) => s.product.id));
    const current = slots[idx];
    const extraAlts = allLiveProducts.filter(
      (p) => p.id !== replacement.id && !currentIds.has(p.id) && p.inStock !== false
    );
    const mergedAlts = Array.from(
      new Map([...(current.alternatives || []), current.product, ...extraAlts].map((p) => [p.id, p])).values()
    )
      .filter((p) => p.id !== replacement.id)
      .slice(0, 5);

    const nextSize = replacement.sizes?.[0] || 'M';
    const nextColor = replacement.colors?.[0]?.name || 'Default';
    const next = slots.map((s, i) =>
      i === idx
        ? {
            ...s,
            product: replacement,
            selectedSize: nextSize,
            selectedColor: nextColor,
            reason: `Swapped into ${outfit.occasion || 'outfit'}`,
            alternatives: mergedAlts,
          }
        : s
    );
    setReplacingIndex(null);
    commitSlots(next);
  };

  const handleAddCompleteOutfit = () => {
    if (!slots.length || addedOutfit) return;
    const inStockSlots = slots.filter((s) => s.product.inStock !== false);
    if (!inStockSlots.length) return;

    inStockSlots.forEach((s) => {
      const matchedVar = s.product.variants?.find(
        (v) =>
          v.color.toLowerCase() === s.selectedColor.toLowerCase() &&
          v.size.toLowerCase() === s.selectedSize.toLowerCase()
      );
      addToCart(s.product, s.selectedSize, s.selectedColor, 1, matchedVar?.id, false);
    });

    setAddedOutfit(true);
    setTimeout(() => setAddedOutfit(false), 4500);
  };

  const getAlternativesForSlot = (idx: number): Product[] => {
    const currentSlot = slots[idx];
    const usedElsewhere = new Set(slots.filter((_, i) => i !== idx).map((s) => s.product.id));
    const combined = [...(currentSlot.alternatives || []), ...allLiveProducts];
    const unique = Array.from(new Map(combined.map((p) => [p.id, p])).values());
    return unique
      .filter((p) => p.id !== currentSlot.product.id && !usedElsewhere.has(p.id) && p.inStock !== false)
      .slice(0, 4);
  };

  if (slots.length === 0) {
    return (
      <div className="mt-2.5 w-full bg-white border border-[#DDD8CE] rounded-2xl p-4 text-xs text-[#706B64]">
        All items were removed from this outfit draft. Ask me to build another outfit anytime!
      </div>
    );
  }

  return (
    <div className="mt-2.5 w-full min-w-0 bg-white border border-blue-200/90 rounded-2xl p-3.5 shadow-sm">
      {/* Outfit Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
            <span className="font-sans font-bold text-xs sm:text-sm text-[#171717] truncate">
              {outfit.title}
            </span>
          </div>
          <p className="text-[11px] text-[#706B64] mt-0.5">{outfit.occasion}</p>
        </div>

        <div className="text-right shrink-0">
          <span className="font-sans font-extrabold text-sm sm:text-base text-[#171717] block">
            {formatPrice(liveTotal)}
          </span>
          {budgetINR && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold mt-0.5 ${
                withinBudget
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border border-amber-200'
              }`}
            >
              {withinBudget ? (
                <>
                  <Check className="w-2.5 h-2.5" />
                  <span>Within {formatPrice(budgetINR)} budget</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-2.5 h-2.5" />
                  <span>{formatPrice(liveTotal - budgetINR)} over target</span>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* Outfit Items */}
      <div className="divide-y divide-slate-100 my-1">
        {slots.map((slot, idx) => {
          const item = slot.product;
          const colors = item.colors?.length ? item.colors.map((c) => c.name) : ['Default'];
          const sizes = item.sizes?.length ? item.sizes : ['M'];
          const alts = getAlternativesForSlot(idx);
          const isSwapping = replacingIndex === idx;
          const activeImg =
            item.variants?.find((v) => v.color.toLowerCase() === slot.selectedColor.toLowerCase() && v.mockupFront)
              ?.mockupFront || item.images.primary;

          return (
            <div key={`${item.id}-${idx}`} className="py-2.5">
              <div className="flex items-start gap-2.5">
                <Link
                  to={getProductRoutePath(item)}
                  onClick={() => onViewProduct?.(item)}
                  className="w-14 h-16 rounded-xl overflow-hidden bg-[#F4F1EA] border border-[#DDD8CE] shrink-0"
                >
                  <img src={activeImg} alt={item.name} className="w-full h-full object-cover object-top" />
                </Link>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] text-[#2563EB] text-[9px] font-bold uppercase tracking-wider">
                      {slot.slot}
                    </span>
                    <span className="font-bold text-xs text-[#171717] shrink-0">
                      {formatPrice(item.priceINR)}
                    </span>
                  </div>

                  <Link
                    to={getProductRoutePath(item)}
                    onClick={() => onViewProduct?.(item)}
                    className="block text-xs font-semibold text-[#171717] hover:text-[#2563EB] truncate mt-1"
                  >
                    {item.name}
                  </Link>

                  {/* Variant Pickers */}
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    {colors.length > 0 && colors[0] !== 'Default' && (
                      <select
                        aria-label={`Color for ${item.name}`}
                        value={slot.selectedColor}
                        onChange={(e) => handleVariantChange(idx, 'selectedColor', e.target.value)}
                        className="text-[11px] bg-[#F4F1EA] border border-[#DDD8CE] rounded-lg px-2 py-1 text-[#171717] max-w-[110px]"
                      >
                        {colors.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    )}

                    <select
                      aria-label={`Size for ${item.name}`}
                      value={slot.selectedSize}
                      onChange={(e) => handleVariantChange(idx, 'selectedSize', e.target.value)}
                      className="text-[11px] bg-[#F4F1EA] border border-[#DDD8CE] rounded-lg px-2 py-1 text-[#171717]"
                    >
                      {sizes.map((s) => (
                        <option key={s} value={s}>
                          Size {s}
                        </option>
                      ))}
                    </select>

                    {alts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setReplacingIndex(isSwapping ? null : idx)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100/80 text-[#2563EB] text-[10px] font-semibold cursor-pointer transition-colors"
                      >
                        <RefreshCw className="w-2.5 h-2.5" />
                        <span>Replace</span>
                        {isSwapping ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleRemoveSlot(idx)}
                      title="Remove item from outfit"
                      aria-label={`Remove ${item.name}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer ml-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Inline Swap Drawer */}
              {isSwapping && alts.length > 0 && (
                <div className="mt-2 p-2.5 rounded-xl bg-[#F4F1EA]/70 border border-[#DDD8CE] space-y-1.5">
                  <span className="block text-[10px] uppercase tracking-wider font-semibold text-[#706B64]">
                    Swap with another live item:
                  </span>
                  <div className="grid grid-cols-1 gap-1.5">
                    {alts.map((alt) => {
                      const diff = alt.priceINR - item.priceINR;
                      return (
                        <button
                          key={alt.id}
                          type="button"
                          onClick={() => handleReplaceSlot(idx, alt)}
                          className="flex items-center gap-2 p-1.5 rounded-lg bg-white hover:bg-[#EFF6FF] border border-[#DDD8CE] hover:border-[#2563EB] text-left transition-colors cursor-pointer"
                        >
                          <img
                            src={alt.images.primary}
                            alt={alt.name}
                            className="w-8 h-9 rounded object-cover shrink-0"
                          />
                          <div className="flex-1 min-w-0">
                            <span className="block text-[11px] font-semibold text-[#171717] truncate">
                              {alt.name}
                            </span>
                            <span className="text-[10px] text-[#706B64]">{alt.category}</span>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="block text-[11px] font-bold text-[#171717]">
                              {formatPrice(alt.priceINR)}
                            </span>
                            {diff !== 0 && (
                              <span
                                className={`text-[9px] font-semibold ${
                                  diff < 0 ? 'text-emerald-700' : 'text-[#706B64]'
                                }`}
                              >
                                {diff < 0 ? `Save ${formatPrice(Math.abs(diff))}` : `+${formatPrice(diff)}`}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add Complete Look CTA */}
      <div className="pt-2.5 border-t border-slate-100 space-y-1.5">
        <button
          type="button"
          onClick={handleAddCompleteOutfit}
          disabled={addedOutfit || slots.every((s) => s.product.inStock === false)}
          className={`w-full min-h-[40px] py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all ${
            addedOutfit
              ? 'bg-emerald-600 text-white cursor-default'
              : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm active:scale-[0.99] cursor-pointer'
          }`}
        >
          {addedOutfit ? (
            <>
              <Check className="w-4 h-4" />
              <span>Added {slots.length} Piece{slots.length === 1 ? '' : 's'} to Bag</span>
            </>
          ) : (
            <>
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>
                Add Complete Outfit ({formatPrice(liveTotal)})
              </span>
            </>
          )}
        </button>

        {addedOutfit && (
          <button
            type="button"
            onClick={() => setIsCartOpen(true)}
            className="w-full py-1 text-[11px] font-semibold text-[#2563EB] hover:underline cursor-pointer text-center"
          >
            Open Shopping Bag →
          </button>
        )}
      </div>
    </div>
  );
};
