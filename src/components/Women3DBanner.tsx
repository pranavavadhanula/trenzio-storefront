import React, { useRef, useState, useCallback } from 'react';

interface Women3DBannerProps {
  onOpenModal?: () => void;
}

export const Women3DBanner: React.FC<Women3DBannerProps> = ({ onOpenModal }) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const [rotate, setRotate] = useState({ x: 0, y: 0 });
  const [glare, setGlare] = useState({ x: 50, y: 50, opacity: 0 });
  const [isHovered, setIsHovered] = useState(false);

  // Smooth mouse move tracking for fluid 3D tilt & movable interactive effect
  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;

    // Tilt range: -8 to +8 deg for cinematic, controlled luxury motion
    const rotX = (0.5 - y) * 12;
    const rotY = (x - 0.5) * 14;

    setRotate({ x: rotX, y: rotY });
    setGlare({ x: x * 100, y: y * 100, opacity: 0.75 });
  }, []);

  const handleMouseEnter = useCallback(() => {
    setIsHovered(true);
  }, []);

  const handleMouseLeave = useCallback(() => {
    setIsHovered(false);
    setRotate({ x: 0, y: 0 });
    setGlare({ x: 50, y: 50, opacity: 0 });
  }, []);

  // Touch support for mobile devices
  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (!cardRef.current || e.touches.length === 0) return;
    const touch = e.touches[0];
    const rect = cardRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (touch.clientY - rect.top) / rect.height));

    const rotX = (0.5 - y) * 10;
    const rotY = (x - 0.5) * 12;

    setIsHovered(true);
    setRotate({ x: rotX, y: rotY });
    setGlare({ x: x * 100, y: y * 100, opacity: 0.6 });
  }, []);

  const handleTouchEnd = useCallback(() => {
    setIsHovered(false);
    setRotate({ x: 0, y: 0 });
    setGlare({ x: 50, y: 50, opacity: 0 });
  }, []);

  return (
    <div className="w-full mb-12 select-none">
      {/* Eyebrow Header directly inspired by user reference: "NEWEST DROPS OF THE SEASON" */}
      <div className="text-center mb-4">
        <span className="text-[11px] sm:text-xs uppercase tracking-[0.32em] font-serif text-[#171717] font-semibold flex items-center justify-center gap-2">
          <span className="w-6 h-[1px] bg-[#DDD8CE]" />
          NEWEST DROPS OF THE SEASON
          <span className="w-6 h-[1px] bg-[#DDD8CE]" />
        </span>
      </div>

      {/* 3D Perspective Canvas Container */}
      <div
        style={{ perspective: '1600px' }}
        className="w-full flex justify-center cursor-pointer"
        onClick={onOpenModal}
      >
        <div
          ref={cardRef}
          onMouseMove={handleMouseMove}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          style={{
            transform: isHovered
              ? `rotateX(${rotate.x.toFixed(2)}deg) rotateY(${rotate.y.toFixed(2)}deg) translateY(-6px) scale3d(1.015, 1.015, 1.015)`
              : 'rotateX(0deg) rotateY(0deg) translateY(0px) scale3d(1, 1, 1)',
            transition: isHovered
              ? 'transform 0.1s ease-out, box-shadow 0.2s ease-out'
              : 'transform 0.6s cubic-bezier(0.2, 0.8, 0.25, 1), box-shadow 0.6s ease-out',
            transformStyle: 'preserve-3d',
          }}
          className="relative w-full rounded-2xl overflow-hidden bg-[#171717] border border-[#DDD8CE]/80 shadow-[0_20px_50px_rgba(23,23,23,0.14),0_2px_8px_rgba(0,0,0,0.06)] hover:shadow-[0_32px_80px_rgba(23,23,23,0.26),0_10px_30px_rgba(0,0,0,0.12)] transition-shadow duration-300 group"
        >
          {/* 16:9 aspect ratio container */}
          <div className="relative aspect-[16/9] sm:aspect-[21/9] w-full overflow-hidden">
            
            {/* Background 4K Editorial Image Layer */}
            <img
              src="/images/banners/trevori_women_editorial_banner_4k.jpg"
              alt="TREVORI Women's Streetwear Campaign Drop"
              className="w-full h-full object-cover object-center filter contrast-[1.04] brightness-[0.98] transition-transform duration-700 ease-out group-hover:scale-105"
              style={{
                imageRendering: '-webkit-optimize-contrast',
                transform: 'translateZ(0px)',
              }}
            />

            {/* Subtle Gradient Overlays for contrast & typography readability */}
            <div className="absolute inset-0 bg-gradient-to-r from-black/40 via-transparent to-black/70 pointer-events-none" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent pointer-events-none" />

            {/* Top Gloss Edge Reflection Beam */}
            <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-white/80 to-transparent opacity-80 pointer-events-none z-30" />

            {/* Dynamic Specular Glare (tracks cursor/finger) */}
            <div
              className="absolute inset-0 pointer-events-none transition-opacity duration-200 z-20"
              style={{
                opacity: glare.opacity,
                background: `radial-gradient(circle at ${glare.x}% ${glare.y}%, rgba(255,255,255,0.45) 0%, rgba(255,255,255,0.1) 25%, transparent 60%)`,
              }}
            />

            {/* 3D PARALLAX FOREGROUND CONTENT */}
            <div
              className="absolute inset-0 p-5 sm:p-8 lg:p-10 flex flex-col justify-between z-30 pointer-events-none"
              style={{ transform: 'translateZ(35px)' }}
            >
              {/* Bottom Row: Stylized Headline */}
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pointer-events-auto">
                
                {/* Left: Atelier Concept Title */}
                <div className="max-w-md">
                  <span className="text-[10px] sm:text-[11px] uppercase tracking-[0.3em] text-[#DDD8CE] font-semibold block mb-1 drop-shadow-sm">
                    TREVORI ATELIER FEMME
                  </span>
                  <h2 className="font-serif text-2xl sm:text-4xl lg:text-5xl font-normal text-white tracking-tight leading-tight drop-shadow-md">
                    The Modern Fluidity
                  </h2>
                  <p className="text-xs sm:text-sm text-neutral-200 font-light mt-1.5 line-clamp-2 sm:line-clamp-none drop-shadow">
                    Heavyweight drop-shoulder graphic jersey & architectural pleated trousers engineered for effortless motion.
                  </p>
                </div>

              </div>

            </div>

          </div>
        </div>
      </div>
    </div>
  );
};
