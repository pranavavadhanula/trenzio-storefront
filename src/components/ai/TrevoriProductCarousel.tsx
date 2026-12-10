import React, { useRef } from 'react';
import { Product } from '../../types';
import { TrevoriProductCard } from './TrevoriProductCard';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface TrevoriProductCarouselProps {
  products: Product[];
  title?: string;
  productReasons?: Record<string, string>;
  onViewProduct?: (product: Product) => void;
}

export const TrevoriProductCarousel: React.FC<TrevoriProductCarouselProps> = ({
  products,
  title,
  productReasons,
  onViewProduct,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  const scroll = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      const scrollAmount = direction === 'left' ? -240 : 240;
      scrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  if (!products || products.length === 0) return null;

  return (
    <div className="relative my-2.5 w-full min-w-0 max-w-full">
      {title && (
        <div className="flex items-center justify-between mb-2 px-0.5">
          <span className="text-[11px] uppercase tracking-wider font-semibold text-[#706B64]">
            {title} ({products.length})
          </span>
          {products.length > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => scroll('left')}
                className="w-7 h-7 flex items-center justify-center rounded-full border border-[#DDD8CE] text-[#706B64] hover:text-[#2563EB] hover:border-[#2563EB] bg-white transition-colors cursor-pointer"
                aria-label="Scroll left"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => scroll('right')}
                className="w-7 h-7 flex items-center justify-center rounded-full border border-[#DDD8CE] text-[#706B64] hover:text-[#2563EB] hover:border-[#2563EB] bg-white transition-colors cursor-pointer"
                aria-label="Scroll right"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      <div
        ref={scrollRef}
        className="flex items-stretch gap-3 overflow-x-auto pb-2 snap-x snap-mandatory px-0.5 max-w-full"
      >
        {products.map((product) => (
          <div key={product.id} className="snap-start shrink-0">
            <TrevoriProductCard
              product={product}
              compact={products.length > 1}
              reason={productReasons?.[product.id]}
              onViewProduct={onViewProduct}
            />
          </div>
        ))}
      </div>
    </div>
  );
};
