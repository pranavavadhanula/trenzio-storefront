import React from 'react';
import { LuxurySnowfall } from '../LuxurySnowfall';

/**
 * Animated editorial campaign panel shared by the Login and Sign Up pages.
 *
 * The campaign photograph already contains its own headline, footnote and
 * "01-04" counters, so the motion layers deliberately avoid re-printing that
 * copy. The panel always fills its grid cell and the image uses object-cover,
 * which keeps the crop identical whether the shorter Login form or the taller
 * Sign Up form sets the row height.
 */
export const AuthEditorialPanel: React.FC = () => {
  return (
    <div className="relative hidden md:block w-full h-full min-h-[460px] md:min-h-full overflow-hidden bg-[#BA2C17] select-none">
      {/* ---- Campaign photograph with slow drift ---- */}
      <div className="absolute inset-0">
        {/* Blurred fill so the full frame can stay contained without hard letterbox bands */}
        <img
          src="/images/auth/login_editorial_red.jpg"
          alt=""
          aria-hidden="true"
          draggable={false}
          className="auth-ken-burns absolute inset-0 h-full w-full object-cover scale-110 blur-2xl opacity-70"
        />

        {/* Full campaign frame: never stretched, never cropped, on Login or Sign Up */}
        <img
          src="/images/auth/login_editorial_red.jpg"
          alt="Editorial campaign portrait in red lighting with sunglasses"
          loading="eager"
          decoding="async"
          draggable={false}
          className="auth-float-soft absolute inset-0 h-full w-full object-contain"
        />

        {/* Editorial duotone wash + legibility gradients */}
        <div className="absolute inset-0 bg-[#BA2C17]/20 mix-blend-multiply" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/20" />
        <div className="absolute inset-0 auth-grain" />

        {/* Animated light sweep across the campaign frame */}
        <div className="auth-light-sweep absolute inset-y-0 w-1/3" aria-hidden="true" />
      </div>

      {/* Existing snowfall motion layer */}
      <LuxurySnowfall count={18} isContainerRelative theme="light-particles" />

      {/* ---- Top brand line ---- */}
      <div className="absolute top-6 sm:top-7 left-6 sm:left-8 right-6 sm:right-8 z-10 flex items-center gap-2">
        <span className="text-[11px] sm:text-xs font-medium tracking-[0.28em] uppercase font-sans auth-shimmer-text">
          TREVORI
        </span>
        <span className="text-white/40 text-[10px]">&bull;</span>
        <span className="text-[10px] sm:text-[11px] tracking-[0.22em] text-white/85 uppercase font-light font-sans">
          WEAR YOUR PERSPECTIVE
        </span>
        <span className="auth-pulse-dot ml-1 h-1 w-1 rounded-full bg-white" aria-hidden="true" />
      </div>

      {/* Animated hairline under the brand line */}
      <div className="auth-line-grow absolute top-14 sm:top-16 left-6 sm:left-8 right-6 sm:right-8 z-10 h-px bg-gradient-to-r from-white/60 via-white/25 to-transparent" />

      {/* ---- Vertical atelier label ---- */}
      <div className="absolute left-3 sm:left-4 top-1/2 z-10 -translate-y-1/2 hidden lg:block">
        <span className="auth-reveal-up block origin-center -rotate-90 whitespace-nowrap text-[9px] uppercase tracking-[0.45em] text-white/55 font-light">
          Atelier &mdash; Autumn / Winter
        </span>
      </div>

      {/* ---- Orbit motion graphic ---- */}
      <div className="absolute bottom-6 left-6 sm:left-8 z-10 h-20 w-20 opacity-80 pointer-events-none" aria-hidden="true">
        <div className="auth-orbit absolute inset-0 rounded-full border border-white/25" />
        <div className="auth-orbit-reverse absolute inset-3 rounded-full border border-white/15" />
        <div className="auth-orbit-dot absolute inset-0 rounded-full">
          <span className="absolute left-1/2 top-0 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_10px_rgba(255,255,255,0.9)]" />
        </div>
        <span className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80" />
      </div>

      {/* ---- Animated corner brackets ---- */}
      <div className="absolute inset-5 z-10 pointer-events-none" aria-hidden="true">
        <span className="auth-line-grow absolute left-0 top-0 h-5 w-5 border-l border-t border-white/30" />
        <span className="auth-line-grow absolute bottom-0 right-0 h-5 w-5 border-b border-r border-white/30" />
      </div>
    </div>
  );
};
