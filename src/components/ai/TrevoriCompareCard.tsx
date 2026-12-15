import React, { useState } from 'react';
import { Product } from '../../types';
import { useShop } from '../../context/ShopContext';
import { getProductRoutePath } from '../../services/productCatalog.mjs';
import { Link } from 'react-router-dom';
import { GitCompare, ShoppingBag, Check, X } from 'lucide-react';

interface TrevoriCompareCardProps {
  products: Product[];
  title?: string;
  onDismiss?: () => void;
  onViewProduct?: (product: Product) => void;
}

export const TrevoriCompareCard: React.FC<TrevoriCompareCardProps> = ({
  products,
  title = 'Side-by-Side Comparison',
  onDismiss,
  onViewProduct,
}) => {
  const { addToCart, formatPrice } = useShop();
  const [addedId, setAddedId] = useState<string | null>(null);

  if (!products || products.length < 2) return null;

  const handleQuickAdd = (product: Product) => {
    if (product.inStock === false || addedId === product.id) return;
    const defaultSize = product.sizes?.[0] || 'M';
    const defaultColor = product.colors?.[0]?.name || 'Default';
    addToCart(product, defaultSize, defaultColor, 1, undefined, false);
    setAddedId(product.id);
    setTimeout(() => setAddedId(null), 1500);
  };

  return (
    <div className="mt-2.5 w-full min-w-0 max-w-full bg-white border border-blue-200/90 rounded-2xl p-3.5 shadow-sm">
      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100 mb-3">
        <div className="flex items-center gap-1.5">
          <GitCompare className="w-4 h-4 text-[#2563EB]" />
          <span className="text-xs font-bold text-[#171717]">{title}</span>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded-lg text-slate-400 hover:text-[#171717] hover:bg-slate-100 cursor-pointer"
            aria-label="Close comparison"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="overflow-x-auto max-w-full pb-1">
        <div
          className="grid gap-2.5"
          style={{
            gridTemplateColumns: `repeat(${products.length}, minmax(150px, 1fr))`,
          }}
        >
          {products.map((p) => {
            const url = getProductRoutePath(p);
            const isAdded = addedId === p.id;
            return (
              <div
                key={p.id}
                className="border border-[#DDD8CE] rounded-xl p-2.5 flex flex-col justify-between bg-[#FBF9F5]"
              >
                <div className="space-y-2 text-[11px]">
                  <Link
                    to={url}
                    onClick={() => onViewProduct?.(p)}
                    className="block aspect-[4/5] rounded-lg overflow-hidden bg-white border border-[#DDD8CE]"
                  >
                    <img src={p.images.primary} alt={p.name} className="w-full h-full object-cover object-top" />
                  </Link>

                  <Link
                    to={url}
                    onClick={() => onViewProduct?.(p)}
                    className="block font-bold text-xs text-[#171717] hover:text-[#2563EB] line-clamp-2 min-h-[2rem]"
                  >
                    {p.name}
                  </Link>

                  <div className="space-y-1 pt-1 border-t border-[#DDD8CE]/70">
                    <div className="flex justify-between">
                      <span className="text-[#706B64]">Price</span>
                      <span className="font-bold text-[#171717]">{formatPrice(p.priceINR)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#706B64]">Stock</span>
                      <span className={p.inStock === false ? 'text-rose-600 font-semibold' : 'text-emerald-700 font-semibold'}>
                        {p.inStock === false ? 'Out' : 'In Stock'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#706B64] block">Colors</span>
                      <span className="font-medium text-[#171717] line-clamp-1">
                        {p.colors.length ? p.colors.map((c) => c.name).join(', ') : 'Default'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#706B64] block">Sizes</span>
                      <span className="font-medium text-[#171717] line-clamp-1">
                        {p.sizes.length ? p.sizes.join(', ') : 'Standard'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#706B64] block">Fabric</span>
                      <span className="text-[#171717] line-clamp-2">{p.fabric}</span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleQuickAdd(p)}
                  disabled={p.inStock === false || isAdded}
                  className={`mt-3 w-full min-h-[34px] py-1.5 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all ${
                    p.inStock === false
                      ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                      : isAdded
                      ? 'bg-emerald-600 text-white'
                      : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer'
                  }`}
                >
                  {isAdded ? (
                    <>
                      <Check className="w-3 h-3" />
                      <span>Added</span>
                    </>
                  ) : (
                    <>
                      <ShoppingBag className="w-3 h-3" />
                      <span>Add</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
