import React, { useEffect, useState } from 'react';
import { useAIStylist } from '../../context/AIStylistContext';
import { TrevoriAIChat } from './TrevoriAIChat';
import { TrevoriBrandAvatar } from './TrevoriBrandAvatar';
import { X, Minimize2, Maximize2, Minus, RotateCcw } from 'lucide-react';

export const TrevoriAIWidget: React.FC = () => {
  const {
    isOpen,
    isExpanded,
    toggleWidget,
    minimizeWidget,
    closeWidget,
    toggleExpand,
    resetConversation,
    preferences,
  } = useAIStylist();

  const [mobileViewport, setMobileViewport] = useState<{ height: number; offsetTop: number } | null>(null);
  const [isMobileScreen, setIsMobileScreen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [wardrobeShowcaseVisible, setWardrobeShowcaseVisible] = useState(false);
  const [legalFooterVisible, setLegalFooterVisible] = useState(false);

  // Keep the floating launcher out of the immersive wardrobe viewport.
  useEffect(() => {
    const wardrobe = document.getElementById('wardrobe');
    if (!wardrobe || !('IntersectionObserver' in window)) return;

    const observer = new IntersectionObserver(
      ([entry]) => setWardrobeShowcaseVisible(entry.isIntersecting && entry.intersectionRatio >= 0.1),
      { threshold: [0, 0.1] }
    );
    observer.observe(wardrobe);
    return () => observer.disconnect();
  }, []);

  // Keep the floating launcher clear of the footer's final legal row on small screens.
  useEffect(() => {
    const legalRow = document.querySelector('footer ul[aria-label="Legal information"]');
    if (!legalRow || !('IntersectionObserver' in window)) return;

    const observer = new IntersectionObserver(
      ([entry]) => setLegalFooterVisible(entry.isIntersecting),
      { rootMargin: '0px 0px 72px 0px' }
    );
    observer.observe(legalRow);
    return () => observer.disconnect();
  }, []);

  // Track responsive mobile breakpoint and VisualViewport height for mobile virtual keyboards
  useEffect(() => {
    const syncViewport = () => {
      const mobile = window.innerWidth < 640;
      setIsMobileScreen(mobile);
      if (!mobile || !isOpen) {
        setMobileViewport(null);
        return;
      }
      const vv = window.visualViewport;
      if (vv) {
        setMobileViewport({
          height: Math.round(vv.height),
          offsetTop: Math.round(vv.offsetTop),
        });
      }
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);

    return () => {
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
    };
  }, [isOpen]);

  // Prevent background body scroll when mobile fullscreen chat is open
  useEffect(() => {
    if (!isOpen || !isMobileScreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, isMobileScreen]);

  const activePrefCount = Object.values(preferences).filter((v) =>
    Array.isArray(v) ? v.length > 0 : Boolean(v)
  ).length;

  return (
    <div className="z-50 select-none font-sans">
      {/* Floating Assistant Launcher */}
      {!isOpen && !wardrobeShowcaseVisible && !(isMobileScreen && legalFooterVisible) && (
        <div
          className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-[max(1.25rem,env(safe-area-inset-right))] z-50"
        >
          <button
            type="button"
            onClick={toggleWidget}
            className="group relative flex h-16 w-16 items-center justify-center rounded-[1.35rem] bg-[#171717] text-[#F4F1EA] shadow-[0_8px_24px_rgba(23,23,23,0.2)] border border-white/15 transition-all duration-300 ease-out hover:scale-105 hover:-translate-y-0.5 hover:bg-[#292724] hover:border-white/30 active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A8A29E] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F4F1EA]"
            aria-label="Open styling help"
          >
            <TrevoriBrandAvatar size="lg" className="shadow-none transition-transform duration-300 ease-out group-hover:rotate-6" />
          </button>
        </div>
      )}

      {/* Open Chat Panel: Fullscreen keyboard-safe on Mobile, Polished Floating Drawer on Desktop */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="Trevori Style AI Shopping Assistant"
          style={
            isMobileScreen && mobileViewport
              ? { height: `${mobileViewport.height}px`, top: `${mobileViewport.offsetTop}px` }
              : undefined
          }
          className={`fixed z-50 flex flex-col bg-[#FBF9F5] shadow-2xl border border-[#DDD8CE] overflow-hidden transition-[width,height,inset] duration-200 ${
            isMobileScreen
              ? 'inset-x-0 top-0 h-[100dvh] rounded-none border-0'
              : isExpanded
              ? 'inset-6 md:inset-10 rounded-2xl'
              : 'right-5 bottom-5 w-[420px] md:w-[450px] max-w-[calc(100vw-2.5rem)] h-[min(680px,calc(100vh-2.5rem))] rounded-2xl'
          }`}
        >
          {/* Header */}
          <div className="shrink-0 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 px-4 bg-[#171717] text-[#F4F1EA] flex items-center justify-between border-b border-white/10">
            <div className="flex items-center gap-2.5 min-w-0">
              <TrevoriBrandAvatar size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="font-serif text-base tracking-wide text-white font-semibold truncate">
                    Trevori Style AI
                  </h3>
                  <span className="px-1.5 py-0.5 rounded-full bg-[#2563EB] text-white text-[9px] font-bold uppercase tracking-wider shrink-0">
                    Stylist
                  </span>
                </div>
                <p className="text-[11px] text-[#DDD8CE]/85 truncate">
                  {activePrefCount > 0
                    ? `${activePrefCount} active preference${activePrefCount === 1 ? '' : 's'} remembered`
                    : 'Real-time Shopify & Atelier Shopping Concierge'}
                </p>
              </div>
            </div>

            {/* Header Controls */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={resetConversation}
                className="min-w-[34px] min-h-[34px] p-1.5 rounded-lg text-[#DDD8CE] hover:text-white hover:bg-white/10 transition-colors cursor-pointer flex items-center justify-center"
                title="Restart conversation & reset preferences"
                aria-label="Restart conversation"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={minimizeWidget}
                className="min-w-[34px] min-h-[34px] p-1.5 rounded-lg text-[#DDD8CE] hover:text-white hover:bg-white/10 transition-colors cursor-pointer flex items-center justify-center"
                title="Minimize assistant"
                aria-label="Minimize assistant"
              >
                <Minus className="w-4 h-4" />
              </button>

              {!isMobileScreen && (
                <button
                  type="button"
                  onClick={toggleExpand}
                  className="min-w-[34px] min-h-[34px] p-1.5 rounded-lg text-[#DDD8CE] hover:text-white hover:bg-white/10 transition-colors cursor-pointer flex items-center justify-center"
                  title={isExpanded ? 'Restore panel size' : 'Expand panel'}
                  aria-label={isExpanded ? 'Restore panel size' : 'Expand panel'}
                >
                  {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                </button>
              )}

              <button
                type="button"
                onClick={closeWidget}
                className="min-w-[34px] min-h-[34px] p-1.5 rounded-lg text-[#DDD8CE] hover:text-white hover:bg-white/10 transition-colors cursor-pointer flex items-center justify-center"
                title="Close assistant"
                aria-label="Close assistant"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Chat Workspace */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <TrevoriAIChat
              onViewProduct={() => {
                if (isMobileScreen) {
                  minimizeWidget();
                }
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
