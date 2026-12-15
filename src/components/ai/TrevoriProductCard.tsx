import React, { useMemo, useState, useEffect } from 'react';
import { Product } from '../../types';
import { useShop } from '../../context/ShopContext';
import { useAIStylist } from '../../context/AIStylistContext';
import { getProductRoutePath } from '../../services/productCatalog.mjs';
import { ShoppingBag, Eye, Check, Sparkles, GitCompare } from 'lucide-react';
import { Link } from 'react-router-dom';

interface TrevoriProductCardProps {
  product: Product;
  compact?: boolean;
  reason?: string;
  onViewProduct?: (product: Product) => void;
}

export const TrevoriProductCard: React.FC<TrevoriProductCardProps> = ({
  product,
  compact = false,
  reason,
  onViewProduct,
}) => {
  const { addToCart, setIsCartOpen, formatPrice } = useShop();
  const { toggleCompareProduct, isComparing } = useAIStylist();

  const availableColors = useMemo(() => {
    if (product.colors?.length) return product.colors;
    const fromVariants = Array.from(
      new Set((product.variants || []).map((v) => v.color).filter((c) => c && c !== 'Default'))
    );
    return fromVariants.map((name) => ({ name, hex: '#171717' }));
  }, [product.colors, product.variants]);

  const [selectedColor, setSelectedColor] = useState<string>(
    availableColors[0]?.name || product.variants?.[0]?.color || 'Default'
  );

  const availableSizes = useMemo(() => {
    if (product.sizes?.length) return product.sizes;
    const fromVariants = Array.from(
      new Set((product.variants || []).map((v) => v.size).filter(Boolean))
    );
    return fromVariants.length ? fromVariants : ['M'];
  }, [product.sizes, product.variants]);

  const [selectedSize, setSelectedSize] = useState<string>(
    availableSizes.find((s) => s.toUpperCase() === 'M') || availableSizes[0] || 'M'
  );
  const [isAdded, setIsAdded] = useState(false);

  // Sync valid defaults if product swaps
  useEffect(() => {
    const firstValidColor = availableColors[0]?.name || product.variants?.[0]?.color || 'Default';
    setSelectedColor(firstValidColor);
    const matchingVariant =
      product.variants?.find((v) => v.available !== false && v.color.toLowerCase() === firstValidColor.toLowerCase()) ||
      product.variants?.find((v) => v.available !== false);
    setSelectedSize(matchingVariant?.size || availableSizes[0] || 'M');
  }, [product.id, availableColors, availableSizes, product.variants]);

  const activeVariant = useMemo(() => {
    if (!product.variants?.length) return undefined;
    return (
      product.variants.find(
        (v) =>
          v.color.toLowerCase() === selectedColor.toLowerCase() &&
          v.size.toLowerCase() === selectedSize.toLowerCase()
      ) ||
      product.variants.find((v) => v.size.toLowerCase() === selectedSize.toLowerCase()) ||
      product.variants.find((v) => v.color.toLowerCase() === selectedColor.toLowerCase())
    );
  }, [product.variants, selectedColor, selectedSize]);

  const isSelectedSizeAvailable = useMemo(() => {
    if (!product.variants?.length) return product.inStock !== false;
    const exact = product.variants.find(
      (v) =>
        v.color.toLowerCase() === selectedColor.toLowerCase() &&
        v.size.toLowerCase() === selectedSize.toLowerCase()
    );
    if (exact) return exact.available !== false;
    const anyForSize = product.variants.find((v) => v.size.toLowerCase() === selectedSize.toLowerCase());
    return anyForSize ? anyForSize.available !== false : product.inStock !== false;
  }, [product.variants, product.inStock, selectedColor, selectedSize]);

  const displayImage = useMemo(() => {
    const byColor = product.variants?.find(
      (v) => v.color.toLowerCase() === selectedColor.toLowerCase() && v.mockupFront
    );
    return byColor?.mockupFront || activeVariant?.mockupFront || product.images.primary;
  }, [product.variants, product.images.primary, selectedColor, activeVariant]);

  const displayPrice = activeVariant?.priceINR && activeVariant.priceINR > 0 ? activeVariant.priceINR : product.priceINR;
  const comparing = isComparing(product.id);
  const productUrl = getProductRoutePath(product);
  const canAdd = product.inStock !== false && isSelectedSizeAvailable && !isAdded;

  const handleAddToCart = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!canAdd) return;

    addToCart(product, selectedSize, selectedColor, 1, activeVariant?.id, false);
    setIsAdded(true);
    setTimeout(() => {
      setIsAdded(false);
    }, 1800);
  };

  const isLowStock =
    product.inStock !== false &&
    typeof product.stockCount === 'number' &&
    product.stockCount > 0 &&
    product.stockCount <= 10;

  return (
    <div
      className={`group relative bg-white border border-[#DDD8CE] rounded-2xl overflow-hidden transition-all duration-300 hover:shadow-[0_10px_26px_rgba(37,99,235,0.1)] hover:border-[#2563EB]/50 flex flex-col ${
        compact ? 'w-[224px] sm:w-[236px] shrink-0' : 'w-full'
      }`}
    >
      {/* Product Image & Status Badges */}
      <div className="relative aspect-[4/5] bg-[#F4F1EA] overflow-hidden">
        <Link
          to={productUrl}
          onClick={() => onViewProduct?.(product)}
          className="block w-full h-full"
        >
          <img
            src={displayImage}
            alt={product.name}
            className="w-full h-full object-cover object-top transition-transform duration-500 group-hover:scale-105"
            loading="lazy"
            onError={(e) => {
              const target = e.target as HTMLImageElement;
              if (target.src !== product.images.secondary && product.images.secondary) {
                target.src = product.images.secondary;
              }
            }}
          />
        </Link>

        {/* Source & Category */}
        <div className="absolute top-2.5 left-2.5 flex flex-col gap-1 z-10 pointer-events-none">
          <span className="px-2 py-0.5 rounded-full bg-[#171717]/85 backdrop-blur-sm text-[9px] font-medium tracking-wider uppercase text-[#F4F1EA]">
            {product.category}
          </span>
        </div>

        {/* Live Availability Pill */}
        <div className="absolute top-2.5 right-2.5 z-10 pointer-events-none">
          {product.inStock === false ? (
            <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-bold uppercase tracking-wider shadow-sm">
              Unavailable
            </span>
          ) : isLowStock ? (
            <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[9px] font-bold uppercase tracking-wider shadow-sm">
              Only {product.stockCount} Left
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded-full bg-emerald-600/90 text-white text-[9px] font-bold uppercase tracking-wider shadow-sm">
              In Stock
            </span>
          )}
        </div>
      </div>

      {/* Product Details */}
      <div className="p-3 flex flex-col flex-1 justify-between bg-white">
        <div>
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#706B64] font-medium mb-1">
            <span>{product.gender}</span>
            {product.source && (
              <span className="uppercase">{product.source}</span>
            )}
          </div>

          <Link
            to={productUrl}
            onClick={() => onViewProduct?.(product)}
            className="block text-[13px] font-sans font-bold text-[#171717] hover:text-[#2563EB] transition-colors line-clamp-1 leading-snug"
            title={product.name}
          >
            {product.name}
          </Link>

          {/* Price */}
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-sm sm:text-base font-extrabold text-[#171717] font-sans tracking-tight">
              {displayPrice > 0 ? formatPrice(displayPrice) : 'Price unavailable'}
            </span>
          </div>

          {/* Why this matches */}
          {reason && (
            <div className="mt-2 px-2.5 py-1.5 rounded-xl bg-[#EFF6FF] border border-blue-100 text-[11px] leading-snug text-[#1E3A8A] flex items-start gap-1.5">
              <Sparkles className="w-3 h-3 text-[#2563EB] shrink-0 mt-0.5" />
              <span className="line-clamp-2">{reason}</span>
            </div>
          )}

          {/* Color Swatches */}
          {availableColors.length > 0 && (
            <div className="mt-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
                {availableColors.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedColor(c.name);
                    }}
                    title={c.name}
                    aria-label={`Select color ${c.name}`}
                    className={`w-5 h-5 rounded-full border transition-all cursor-pointer shrink-0 ${
                      selectedColor === c.name
                        ? 'ring-2 ring-[#2563EB] ring-offset-1 scale-105'
                        : 'border-slate-300 hover:scale-105'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
                <span className="text-[10px] text-[#706B64] ml-1 truncate">
                  {selectedColor}
                </span>
              </div>
            </div>
          )}

          {/* Size Selector Pills */}
          {availableSizes.length > 0 && (
            <div className="mt-2 flex items-center flex-wrap gap-1">
              {availableSizes.slice(0, 6).map((s) => {
                const variantForSize = product.variants?.find(
                  (v) =>
                    v.size.toLowerCase() === s.toLowerCase() &&
                    (selectedColor === 'Default' || v.color.toLowerCase() === selectedColor.toLowerCase())
                );
                const sizeAvailable = variantForSize ? variantForSize.available !== false : product.inStock !== false;
                return (
                  <button
                    key={s}
                    type="button"
                    disabled={!sizeAvailable}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedSize(s);
                    }}
                    className={`min-h-[26px] px-2 py-0.5 text-[10px] font-semibold rounded-md transition-all ${
                      !sizeAvailable
                        ? 'bg-slate-100 text-slate-300 line-through cursor-not-allowed'
                        : selectedSize === s
                        ? 'bg-[#171717] text-white shadow-sm cursor-pointer'
                        : 'bg-[#F4F1EA] text-[#171717] hover:bg-[#DDD8CE] cursor-pointer'
                    }`}
                  >
                    {s}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleAddToCart}
              disabled={!canAdd}
              className={`flex-1 min-h-[36px] py-1.5 px-2.5 rounded-xl text-xs font-semibold tracking-wide transition-all flex items-center justify-center gap-1.5 ${
                product.inStock === false || !isSelectedSizeAvailable
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : isAdded
                  ? 'bg-emerald-600 text-white cursor-default'
                  : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm active:scale-[0.98] cursor-pointer'
              }`}
            >
              {isAdded ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Added to Bag</span>
                </>
              ) : product.inStock === false || !isSelectedSizeAvailable ? (
                <span>Out of Stock</span>
              ) : (
                <>
                  <ShoppingBag className="w-3.5 h-3.5" />
                  <span>Add to Bag</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => toggleCompareProduct(product)}
              title={comparing ? 'Remove from comparison' : 'Compare item'}
              aria-label={comparing ? `Remove ${product.name} from compare` : `Compare ${product.name}`}
              className={`min-h-[36px] min-w-[36px] p-2 rounded-xl border transition-colors cursor-pointer flex items-center justify-center ${
                comparing
                  ? 'bg-[#EFF6FF] border-[#2563EB] text-[#2563EB]'
                  : 'border-[#DDD8CE] text-[#706B64] hover:text-[#2563EB] hover:border-[#2563EB]'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
            </button>

            <Link
              to={productUrl}
              onClick={() => onViewProduct?.(product)}
              className="min-h-[36px] min-w-[36px] p-2 rounded-xl border border-[#DDD8CE] text-[#706B64] hover:text-[#2563EB] hover:border-[#2563EB] transition-colors flex items-center justify-center"
              title="View Product"
              aria-label={`View ${product.name}`}
            >
              <Eye className="w-3.5 h-3.5" />
            </Link>
          </div>

          {isAdded && (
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
    </div>
  );
};
