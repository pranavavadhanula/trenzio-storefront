import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

type ScrollMetrics = {
  scrollHeight: number;
  clientHeight: number;
  maxScroll: number;
  scrollY: number;
  trackHeight: number;
  thumbHeight: number;
  maxThumbTravel: number;
  thumbTop: number;
  scrollable: boolean;
};

const MIN_THUMB_HEIGHT_PX = 40;
const KEYBOARD_STEP_PX = 64;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function readDocumentScrollY(maxScroll: number) {
  const raw = window.scrollY ?? document.documentElement.scrollTop ?? 0;
  return clamp(raw, 0, maxScroll);
}

function isDocumentScrollLocked() {
  const docOverflowY = window.getComputedStyle(document.documentElement).overflowY;
  const bodyOverflowY = window.getComputedStyle(document.body).overflowY;
  return docOverflowY === 'hidden' || bodyOverflowY === 'hidden';
}

/**
 * Slim, accessible, futuristic vertical scrollbar anchored to the extreme right
 * edge of the viewport. Tracks real document scroll metrics, supports smooth thumb
 * dragging, proportional track jumping, dynamic layout updates, and keyboard
 * navigation without interfering with 3D canvas interactions.
 */
export const FuturisticScrollbar: React.FC = () => {
  const { pathname } = useLocation();
  const trackContainerRef = useRef<HTMLDivElement>(null);
  const trackRailRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const dragRef = useRef<{
    mode: 'thumb' | 'track';
    pointerId: number;
    startClientY: number;
    startScrollTop: number;
  } | null>(null);

  const metricsRef = useRef<ScrollMetrics>({
    scrollHeight: 0,
    clientHeight: 0,
    maxScroll: 0,
    scrollY: 0,
    trackHeight: 0,
    thumbHeight: MIN_THUMB_HEIGHT_PX,
    maxThumbTravel: 0,
    thumbTop: 0,
    scrollable: false,
  });

  const lastDomRef = useRef({
    height: '',
    transform: '',
    ariaMax: '',
    ariaNow: '',
  });

  const [visible, setVisible] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const syncMetrics = useCallback(() => {
    const docEl = document.documentElement;
    const scrollHeight = Math.max(docEl.scrollHeight, document.body?.scrollHeight ?? 0);
    const clientHeight = docEl.clientHeight || window.innerHeight;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const scrollLocked = isDocumentScrollLocked();
    const scrollable = maxScroll > 1 && !scrollLocked;

    const railEl = trackRailRef.current;
    const trackHeight = railEl ? railEl.getBoundingClientRect().height : Math.max(0, window.innerHeight - 16);
    const ratio = scrollHeight > 0 ? clientHeight / scrollHeight : 1;
    const minThumb = Math.min(MIN_THUMB_HEIGHT_PX, trackHeight * 0.5);
    const thumbHeight = trackHeight > 0 ? clamp(trackHeight * ratio, minThumb, trackHeight) : MIN_THUMB_HEIGHT_PX;
    const maxThumbTravel = Math.max(0, trackHeight - thumbHeight);
    const scrollY = readDocumentScrollY(maxScroll);
    const thumbTop = maxScroll > 0 ? (scrollY / maxScroll) * maxThumbTravel : 0;

    metricsRef.current = {
      scrollHeight,
      clientHeight,
      maxScroll,
      scrollY,
      trackHeight,
      thumbHeight,
      maxThumbTravel,
      thumbTop,
      scrollable,
    };

    const thumbEl = thumbRef.current;
    if (thumbEl) {
      const nextHeight = `${thumbHeight.toFixed(2)}px`;
      const nextTransform = `translate3d(0, ${thumbTop.toFixed(2)}px, 0)`;
      if (lastDomRef.current.height !== nextHeight) {
        thumbEl.style.height = nextHeight;
        lastDomRef.current.height = nextHeight;
      }
      if (lastDomRef.current.transform !== nextTransform) {
        thumbEl.style.transform = nextTransform;
        lastDomRef.current.transform = nextTransform;
      }
    }

    const containerEl = trackContainerRef.current;
    if (containerEl) {
      const nextMax = String(Math.round(maxScroll));
      const nextNow = String(Math.round(scrollY));
      if (lastDomRef.current.ariaMax !== nextMax) {
        containerEl.setAttribute('aria-valuemax', nextMax);
        lastDomRef.current.ariaMax = nextMax;
      }
      if (lastDomRef.current.ariaNow !== nextNow) {
        containerEl.setAttribute('aria-valuenow', nextNow);
        lastDomRef.current.ariaNow = nextNow;
      }
    }

    setVisible((prev) => (prev === scrollable ? prev : scrollable));
  }, []);

  const scheduleSync = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      syncMetrics();
    });
  }, [syncMetrics]);

  useLayoutEffect(() => {
    syncMetrics();
  }, [syncMetrics]);

  useEffect(() => {
    syncMetrics();

    window.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('orientationchange', scheduleSync);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleSync) : null;
    resizeObserver?.observe(document.documentElement);
    if (document.body) {
      resizeObserver?.observe(document.body);
    }
    if (trackRailRef.current) {
      resizeObserver?.observe(trackRailRef.current);
    }

    const mutationObserver =
      typeof MutationObserver !== 'undefined' && document.body
        ? new MutationObserver((records) => {
            const selfRoot = trackContainerRef.current;
            const hasExternalMutation = records.some(
              (record) => !selfRoot || !selfRoot.contains(record.target)
            );
            if (hasExternalMutation) {
              scheduleSync();
            }
          })
        : null;
    if (mutationObserver && document.body) {
      mutationObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style', 'class'],
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class'],
      });
    }

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      window.removeEventListener('scroll', scheduleSync);
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', scheduleSync);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [scheduleSync, syncMetrics]);

  // Re-sync after route changes settle
  useEffect(() => {
    syncMetrics();
    const timer = window.setTimeout(syncMetrics, 80);
    return () => window.clearTimeout(timer);
  }, [pathname, syncMetrics]);

  const scrollInstantTo = useCallback(
    (targetTop: number) => {
      const { maxScroll } = metricsRef.current;
      const clamped = clamp(targetTop, 0, maxScroll);
      window.scrollTo({
        top: clamped,
        behavior: 'instant' as ScrollBehavior,
      });
      syncMetrics();
    },
    [syncMetrics]
  );

  const endDrag = useCallback((target: HTMLElement | null, pointerId?: number) => {
    if (target && pointerId !== undefined && target.hasPointerCapture?.(pointerId)) {
      try {
        target.releasePointerCapture(pointerId);
      } catch {
        // Ignore if pointer capture already released
      }
    }
    dragRef.current = null;
    setIsDragging(false);
    document.body.style.userSelect = '';
  }, []);

  useEffect(() => {
    return () => {
      document.body.style.userSelect = '';
    };
  }, []);

  const stopBubble = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  const handleThumbPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    syncMetrics();

    dragRef.current = {
      mode: 'thumb',
      pointerId: event.pointerId,
      startClientY: event.clientY,
      startScrollTop: metricsRef.current.scrollY,
    };

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore on unsupported synthetic events
    }

    setIsDragging(true);
    document.body.style.userSelect = 'none';
  };

  const handleTrackPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (
      thumbRef.current &&
      (event.target === thumbRef.current || thumbRef.current.contains(event.target as Node))
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    syncMetrics();

    const rail = trackRailRef.current;
    if (!rail) return;

    const railRect = rail.getBoundingClientRect();
    const { thumbHeight, maxThumbTravel, maxScroll } = metricsRef.current;
    const clickY = event.clientY - railRect.top;
    const targetThumbTop = clamp(clickY - thumbHeight / 2, 0, maxThumbTravel);
    const targetScrollTop = maxThumbTravel > 0 ? (targetThumbTop / maxThumbTravel) * maxScroll : 0;

    scrollInstantTo(targetScrollTop);

    dragRef.current = {
      mode: 'track',
      pointerId: event.pointerId,
      startClientY: event.clientY,
      startScrollTop: metricsRef.current.scrollY,
    };

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore on unsupported synthetic events
    }

    setIsDragging(true);
    document.body.style.userSelect = 'none';
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    event.preventDefault();
    event.stopPropagation();

    const { maxScroll, maxThumbTravel } = metricsRef.current;
    if (maxThumbTravel <= 0 || maxScroll <= 0) return;

    const deltaY = event.clientY - drag.startClientY;
    const scrollDelta = (deltaY / maxThumbTravel) * maxScroll;
    scrollInstantTo(drag.startScrollTop + scrollDelta);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag(event.currentTarget, event.pointerId);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    syncMetrics();
    const { scrollY, clientHeight, maxScroll } = metricsRef.current;
    const pageStep = Math.max(160, Math.round(clientHeight * 0.85));

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        scrollInstantTo(scrollY + KEYBOARD_STEP_PX);
        break;
      case 'ArrowUp':
        event.preventDefault();
        scrollInstantTo(scrollY - KEYBOARD_STEP_PX);
        break;
      case 'PageDown':
        event.preventDefault();
        scrollInstantTo(scrollY + pageStep);
        break;
      case 'PageUp':
        event.preventDefault();
        scrollInstantTo(scrollY - pageStep);
        break;
      case 'Home':
        event.preventDefault();
        scrollInstantTo(0);
        break;
      case 'End':
        event.preventDefault();
        scrollInstantTo(maxScroll);
        break;
      case ' ':
        event.preventDefault();
        scrollInstantTo(scrollY + (event.shiftKey ? -pageStep : pageStep));
        break;
      default:
        break;
    }
  };

  const active = isHovered || isDragging;

  return (
    <div
      ref={trackContainerRef}
      data-futuristic-scrollbar="true"
      data-scrollbar-visible={visible ? 'true' : 'false'}
      data-scrollbar-dragging={isDragging ? 'true' : 'false'}
      role="scrollbar"
      aria-label="Website vertical scrollbar"
      aria-orientation="vertical"
      aria-controls="root"
      aria-valuemin={0}
      tabIndex={visible ? 0 : -1}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onPointerDown={handleTrackPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onMouseDown={stopBubble}
      onClick={stopBubble}
      onTouchStart={stopBubble}
      className={`group/scrollbar fixed right-0 top-1.5 bottom-1.5 z-50 flex w-3.5 sm:w-4 cursor-pointer select-none justify-end pr-[2px] sm:pr-[3px] touch-none transition-opacity duration-200 focus-visible:outline-none ${
        visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
      }`}
    >
      {/* Dark transparent futuristic track */}
      <div
        ref={trackRailRef}
        data-scrollbar-track="true"
        className={`trevori-scrollbar-track relative h-full rounded-full transition-all duration-200 focus-visible:ring-2 ${
          active ? 'w-[8px] sm:w-[9px] trevori-scrollbar-track-active' : 'w-[6px] sm:w-[7px]'
        }`}
      >
        {/* Electric-blue & neon-cyan proportional thumb */}
        <div
          ref={thumbRef}
          data-scrollbar-thumb="true"
          onPointerDown={handleThumbPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onMouseDown={stopBubble}
          onClick={stopBubble}
          onTouchStart={stopBubble}
          className={`trevori-scrollbar-thumb absolute inset-x-0 top-0 rounded-full will-change-transform ${
            active ? 'trevori-scrollbar-thumb-active' : ''
          }`}
        >
          <span className="pointer-events-none absolute inset-x-[1px] top-1.5 bottom-1.5 rounded-full bg-gradient-to-b from-[#eaf7ff]/70 via-[#42e9ff]/25 to-[#eaf7ff]/60 opacity-80" />
        </div>
      </div>
    </div>
  );
};

export default FuturisticScrollbar;
