import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { useShop } from '../../context/ShopContext';
import { ProductCard } from '../ProductCard';
import type { Product } from '../../types';
import { getProductRoutePath } from '../../services/productCatalog.mjs';
import { WardrobeScene } from './WardrobeScene';

// Probing WebGL creates a real context, so cache the result for the lifetime of
// the page: the capability cannot change between mounts.
let webglSupportCache: boolean | null = null;

function detectWebGLAvailability(): boolean {
  if (webglSupportCache !== null) return webglSupportCache;
  if (typeof document === 'undefined') return true;

  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2') || canvas.getContext('webgl');
    webglSupportCache = Boolean(context);
    if (context) {
      // Release the probe context immediately so it never counts against the
      // browser's small WebGL context budget.
      context.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    webglSupportCache = false;
  }

  return webglSupportCache;
}

type WardrobeExperienceProps = {
  products: Product[];
  isLoading?: boolean;
};

function WardrobeGrid({ products }: { products: Product[] }) {
  if (products.length === 0) {
    return <div className="min-h-[320px]" />;
  }

  return (
    <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 sm:gap-5 sm:p-6 lg:grid-cols-4">
      {products.slice(0, 8).map((product) => (
        <ProductCard key={product.id} product={product} />
      ))}
    </div>
  );
}

type BoundaryProps = {
  children: React.ReactNode;
  onError: (error: Error) => void;
};

class WardrobeBoundary extends React.Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error('3D wardrobe failed to render:', error);
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function WardrobeExperience({ products }: WardrobeExperienceProps) {
  const { formatPrice } = useShop();
  const [open, setOpen] = useState(false);
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [autoRotating, setAutoRotating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [webglAvailable] = useState(detectWebGLAvailability);
  const [useGrid, setUseGrid] = useState(() => !webglAvailable);
  const [failure, setFailure] = useState<string | null>(null);
  const [sceneAttempt, setSceneAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [visible, setVisible] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);

  const wardrobeProducts = useMemo(() => products.slice(0, 8), [products]);

  useEffect(() => {
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotion = () => setReducedMotion(motionQuery.matches);
    updateMotion();
    motionQuery.addEventListener?.('change', updateMotion);

    const node = containerRef.current;
    let observer: IntersectionObserver | undefined;
    if (node && 'IntersectionObserver' in window) {
      observer = new IntersectionObserver(
        ([entry]) => setVisible(entry.isIntersecting),
        { rootMargin: '320px 0px' }
      );
      observer.observe(node);
    }

    return () => {
      motionQuery.removeEventListener?.('change', updateMotion);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (selectedId && !wardrobeProducts.some((product) => product.id === selectedId)) {
      setSelectedId(null);
    }
    if (hoveredId && !wardrobeProducts.some((product) => product.id === hoveredId)) {
      setHoveredId(null);
    }
  }, [hoveredId, selectedId, wardrobeProducts]);

  const selected = wardrobeProducts.find((product) => product.id === selectedId) ?? null;
  const show3D = webglAvailable && !useGrid && !failure;

  useEffect(() => {
    if (!webglAvailable || !show3D || ready || failure) return;
    const watchdog = window.setTimeout(() => {
      setFailure('The 3D wardrobe took too long to initialize. Please retry or switch to grid view.');
    }, 10000);
    return () => window.clearTimeout(watchdog);
  }, [webglAvailable, show3D, ready, failure, sceneAttempt]);

  const retryScene = () => {
    setReady(false);
    setFailure(null);
    setSceneAttempt((attempt) => attempt + 1);
  };

  const toggleDoors = () => {
    setOpen((value) => !value);
    setHoveredId(null);
  };

  const toggleLeftDrawer = () => {
    setLeftDrawerOpen((value) => !value);
  };

  const toggleRightDrawer = () => {
    setRightDrawerOpen((value) => !value);
  };

  return (
    <section
      aria-label="Interactive 3D wardrobe"
      data-wardrobe-ready={ready ? 'true' : 'false'}
      data-wardrobe-open={open ? 'true' : 'false'}
      data-drawer-left={leftDrawerOpen ? 'true' : 'false'}
      data-drawer-right={rightDrawerOpen ? 'true' : 'false'}
      data-auto-rotating={autoRotating ? 'true' : 'false'}
      className="relative h-[clamp(420px,64svh,calc(100svh-var(--trevori-nav-h,0px)))] sm:h-[calc(100svh-var(--trevori-nav-h,0px))] sm:min-h-[min(560px,calc(100svh-var(--trevori-nav-h,0px)))] w-full overflow-hidden bg-[#F4F1EA]"
    >
      <div
        ref={containerRef}
        className={`relative h-full w-full ${show3D ? 'touch-pan-y [&_canvas]:!touch-pan-y' : ''}`}
      >
        {show3D && (
          <WardrobeBoundary
            key={sceneAttempt}
            onError={(error) => setFailure(error.message || 'The 3D preview could not start.')}
          >
            <div
              className={`h-full w-full transition-opacity duration-700 ${
                ready ? 'opacity-100' : 'opacity-0'
              }`}
            >
              <WardrobeScene
                products={wardrobeProducts}
                active={visible || !ready}
                open={open}
                onToggleOpen={toggleDoors}
                leftDrawerOpen={leftDrawerOpen}
                onToggleLeftDrawer={toggleLeftDrawer}
                rightDrawerOpen={rightDrawerOpen}
                onToggleRightDrawer={toggleRightDrawer}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onHover={setHoveredId}
                onAutoRotateChange={setAutoRotating}
                reducedMotion={reducedMotion}
                onReady={() => setReady(true)}
                onError={(error) => setFailure(error.message)}
                topInset={0}
                bottomInset={0}
              />
            </div>
          </WardrobeBoundary>
        )}

        {failure && !useGrid && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#F4F1EA] px-6 text-center" role="alert">
            <div className="max-w-sm border border-[#DDD8CE] bg-white p-6 text-[#171717] shadow-[0_18px_50px_rgba(60,48,34,0.14)]">
              <p className="font-serif text-lg text-[#171717]">The 3D wardrobe could not load.</p>
              <p className="mt-2 text-xs text-[#706B64]">{failure}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button type="button" onClick={retryScene} className="border border-[#171717] bg-[#171717] px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-white">
                  Retry wardrobe
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFailure(null);
                    setUseGrid(true);
                  }}
                  className="border border-[#DDD8CE] bg-white px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#171717]"
                >
                  Grid view
                </button>
              </div>
            </div>
          </div>
        )}

        {!show3D && (
          <div className="h-full overflow-y-auto pb-6">
            {!webglAvailable && (
              <div className="relative z-40 mx-auto mb-2 max-w-md px-4 sm:px-6" role="status">
                <p className="border border-[#DDD8CE] bg-white px-4 py-3 text-center text-xs text-[#706B64]">
                  3D preview is unavailable in this browser.
                </p>
              </div>
            )}
            <WardrobeGrid products={wardrobeProducts} />
          </div>
        )}

        {/* Selected piece detail card */}
        {show3D && selected && (
          <div className="absolute inset-x-3 bottom-3 z-20 border border-[#DDD8CE] bg-white/95 text-[#171717] shadow-[0_18px_60px_rgba(60,48,34,0.18)] backdrop-blur-md sm:inset-x-auto sm:bottom-5 sm:left-5 sm:w-[360px]">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              aria-label="Close piece details"
              className="absolute right-2 top-2 z-10 p-1 text-[#706B64] transition-colors hover:text-[#171717]"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="flex gap-3 p-3 sm:gap-4 sm:p-4">
              <div className="h-28 w-24 shrink-0 overflow-hidden bg-[#F4F1EA] sm:h-32 sm:w-28">
                {selected.images?.primary ? (
                  <img
                    src={selected.images.primary}
                    alt={selected.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                    onError={(event) => {
                      event.currentTarget.style.display = 'none';
                    }}
                  />
                ) : null}
              </div>
              <div className="min-w-0 flex-1 pr-6">
                <p className="text-[9px] font-semibold uppercase tracking-[0.26em] text-[#8A6741]">
                  {selected.category} &middot; {selected.gender}
                </p>
                <h3 className="mt-1 truncate font-serif text-lg leading-tight text-[#171717]">
                  {selected.name}
                </h3>
                <p className="mt-1 text-xs text-[#706B64]">{formatPrice(selected.priceINR)}</p>
                {selected.sizes?.length ? (
                  <p className="mt-2 text-[10px] uppercase tracking-[0.14em] text-[#706B64]">
                    Sizes {selected.sizes.slice(0, 6).join(' / ')}
                  </p>
                ) : null}
                {selected.colors?.length ? (
                  <div className="mt-2 flex items-center gap-1.5">
                    {selected.colors.slice(0, 5).map((color) => (
                      <span
                        key={`${selected.id}-${color.name}`}
                        title={color.name}
                        className="h-3 w-3 rounded-full border border-[#b9ab96]"
                        style={{ backgroundColor: color.hex }}
                      />
                    ))}
                  </div>
                ) : null}
                <Link
                  to={getProductRoutePath(selected)}
                  className="mt-3 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#171717] underline decoration-[#A27A4C] decoration-1 underline-offset-4 transition-colors hover:text-[#8A6741]"
                >
                  View full details <span aria-hidden="true">&rarr;</span>
                </Link>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default WardrobeExperience;
