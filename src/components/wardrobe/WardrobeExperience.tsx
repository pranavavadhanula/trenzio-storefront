import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { useShop } from '../../context/ShopContext';
import { ProductCard } from '../ProductCard';
import type { Product } from '../../types';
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
    return (
      <div className="flex min-h-[320px] items-center justify-center px-6 py-16 text-center">
        <p className="max-w-sm font-serif text-xl text-[#3c342a]">
          The atelier is being prepared. Please check back in a moment.
        </p>
      </div>
    );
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

export function WardrobeExperience({ products, isLoading = false }: WardrobeExperienceProps) {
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
  const headerRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const [insets, setInsets] = useState({ top: 0, bottom: 0 });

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

  // Measure the UI overlaying the canvas so the 3D camera can centre and fit the
  // wardrobe inside the area that is actually free of text and controls.
  useLayoutEffect(() => {
    const header = headerRef.current;
    const hint = hintRef.current;

    const measure = () => {
      const container = containerRef.current;
      const top = header ? Math.round(header.getBoundingClientRect().height) : 0;
      const bottom =
        hint && container
          ? Math.max(
              0,
              Math.round(
                container.getBoundingClientRect().bottom -
                  hint.getBoundingClientRect().top
              )
            )
          : 0;
      setInsets((prev) =>
        prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
      );
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    if (header) resizeObserver.observe(header);
    if (hint) resizeObserver.observe(hint);
    window.addEventListener('resize', measure);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', measure);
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
  const hovered = wardrobeProducts.find((product) => product.id === hoveredId) ?? null;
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
      className="relative h-[calc(100svh-var(--trevori-nav-h,0px))] min-h-[560px] w-full overflow-hidden bg-[#efe8dc]"
    >
      {/* Editorial header — pointer-events-none on wrapper so upper doors remain clickable across the full frame */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-30 h-56 bg-gradient-to-b from-[#f7f2e8] via-[#f7f2e8]/85 to-transparent sm:h-64" />
      <div ref={headerRef} className="pointer-events-none absolute inset-x-0 top-0 z-40 flex flex-wrap items-end justify-between gap-3 px-4 pb-10 pt-4 sm:gap-4 sm:px-8 sm:pt-6">
        <div>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.34em] text-[#9a876c]">
            Trevori Atelier &middot; Interactive 3D
          </p>
          <h2 className="font-serif text-xl font-normal tracking-tight text-[#2b251e] sm:text-2xl">
            Step inside the wardrobe
          </h2>
          <p className="mt-1 text-[11px] font-light text-[#7b7061] sm:text-xs">
            {isLoading
              ? 'Preparing the collection\u2026'
              : `${wardrobeProducts.length} curated piece${wardrobeProducts.length === 1 ? '' : 's'} from the live collection`}
          </p>
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          {show3D && (
            <button
              type="button"
              onClick={toggleDoors}
              className="border border-[#2b251e] bg-[#2b251e] px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#fbf7ef] transition-colors hover:bg-black"
            >
              {open ? 'Close doors' : 'Open wardrobe'}
            </button>
          )}
          {webglAvailable && (
            <button
              type="button"
              onClick={() => {
                if (useGrid) {
                  setReady(false);
                  setFailure(null);
                  setSceneAttempt((attempt) => attempt + 1);
                  setUseGrid(false);
                } else {
                  setReady(false);
                  setUseGrid(true);
                }
              }}
              className="border border-[#c9bda9] bg-[#fffdf8] px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#5f5546] transition-colors hover:border-[#2b251e] hover:text-[#2b251e]"
            >
              {useGrid ? '3D view' : 'Grid view'}
            </button>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        className={`relative h-full w-full ${show3D ? 'touch-none' : ''}`}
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
                topInset={insets.top}
                bottomInset={insets.bottom}
              />
            </div>
          </WardrobeBoundary>
        )}

        {show3D && !ready && !failure && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#efe8dc]/80" role="status" aria-live="polite">
            <div className="flex flex-col items-center gap-3 text-center text-[#7b7061]">
              <div className="h-12 w-12 animate-pulse rounded-full bg-[#e2d7c5]" />
              <p className="text-xs font-medium tracking-wide">Preparing the 3D wardrobe…</p>
            </div>
          </div>
        )}

        {failure && !useGrid && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#efe8dc] px-6 text-center" role="alert">
            <div className="max-w-sm border border-[#c9bda9] bg-[#fbf8f1] p-6 shadow-[0_18px_50px_rgba(60,48,34,0.14)]">
              <p className="font-serif text-lg text-[#2b251e]">The 3D wardrobe could not load.</p>
              <p className="mt-2 text-xs text-[#7b7061]">{failure}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button type="button" onClick={retryScene} className="border border-[#2b251e] bg-[#2b251e] px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#fbf7ef]">
                  Retry wardrobe
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFailure(null);
                    setUseGrid(true);
                  }}
                  className="border border-[#c9bda9] bg-[#fffdf8] px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#5f5546]"
                >
                  Grid view
                </button>
              </div>
            </div>
          </div>
        )}

        {!show3D && (
          <div className="h-full overflow-y-auto pb-6 pt-24 sm:pt-28">
            {!webglAvailable && (
              <div className="relative z-40 mx-auto mb-2 max-w-md px-4 sm:px-6" role="status">
                <p className="border border-[#c9bda9] bg-[#fbf8f1] px-4 py-3 text-center text-xs text-[#7b7061]">
                  3D preview is unavailable in this browser.
                </p>
              </div>
            )}
            <WardrobeGrid products={wardrobeProducts} />
          </div>
        )}

        {/* Interaction hint / hovered piece caption */}
        {show3D && (
          <div
            ref={hintRef}
            className={`pointer-events-none absolute bottom-4 left-4 z-10 max-w-[75%] transition-opacity duration-300 sm:bottom-5 sm:left-6 ${
              selected ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <p className="mb-1 text-[9px] font-semibold uppercase tracking-[0.28em] text-[#8b7c66]">
              {hovered ? 'In focus' : autoRotating ? 'Auto-rotating · Interactive 3D' : 'Gallery controls'}
            </p>
            <p className="min-h-[2.6em] font-serif text-base leading-tight text-[#2b251e] sm:min-h-[1.35em] sm:text-lg">
              {hovered
                ? hovered.name
                : open
                ? 'Drag to explore \u00b7 select a garment or slide drawers'
                : 'Tap upper doors for shelves \u00b7 tap lower drawers to slide'}
            </p>
            <p className="mt-1 hidden text-[10px] text-[#7b7061] sm:block">
              {open
                ? 'Tap doors to close \u00b7 scroll or pinch to zoom'
                : 'Drag to orbit 360\u00b0 \u00b7 scroll or pinch to zoom'}
            </p>
          </div>
        )}

        {/* Selected piece detail card */}
        {show3D && selected && (
          <div className="absolute inset-x-3 bottom-3 z-20 border border-[#c9bda9] bg-[#fbf8f1]/95 shadow-[0_18px_60px_rgba(60,48,34,0.22)] backdrop-blur-md sm:inset-x-auto sm:bottom-5 sm:left-5 sm:w-[360px]">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              aria-label="Close piece details"
              className="absolute right-2 top-2 z-10 p-1 text-[#7b7061] transition-colors hover:text-[#2b251e]"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="flex gap-3 p-3 sm:gap-4 sm:p-4">
              <div className="h-28 w-24 shrink-0 overflow-hidden bg-[#e9e0d2] sm:h-32 sm:w-28">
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
                <p className="text-[9px] font-semibold uppercase tracking-[0.26em] text-[#9a876c]">
                  {selected.category} &middot; {selected.gender}
                </p>
                <h3 className="mt-1 truncate font-serif text-lg leading-tight text-[#2b251e]">
                  {selected.name}
                </h3>
                <p className="mt-1 text-xs text-[#5f5546]">{formatPrice(selected.priceINR)}</p>
                {selected.sizes?.length ? (
                  <p className="mt-2 text-[10px] uppercase tracking-[0.14em] text-[#7b7061]">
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
                  to={`/products/${selected.id}`}
                  className="mt-3 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#2b251e] underline decoration-[#b9a78c] decoration-1 underline-offset-4 transition-colors hover:text-[#8a6f45]"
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
