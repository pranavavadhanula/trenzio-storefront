import React from 'react';
import { X, Ruler } from 'lucide-react';
import { useShop } from '../context/ShopContext';

interface SizingModalProps {
  isOpen?: boolean;
  onClose?: () => void;
}

export const SizingModal: React.FC<SizingModalProps> = ({ isOpen, onClose }) => {
  const { isSizeGuideOpen: contextIsOpen, setIsSizeGuideOpen } = useShop();

  const visible = isOpen !== undefined ? isOpen : contextIsOpen;
  const handleClose = onClose || (() => setIsSizeGuideOpen(false));

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 overflow-y-auto font-sans">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm"
        onClick={handleClose}
      />

      {/* Modal Box */}
      <div className="relative w-full max-w-xl bg-[#FFFFFF] border border-[#DDD8CE] p-6 sm:p-8 shadow-2xl z-10 space-y-6 text-[#171717]">
        <div className="flex items-center justify-between border-b border-[#DDD8CE] pb-4">
          <div className="flex items-center gap-2">
            <Ruler className="w-5 h-5 text-[#B9AA96]" />
            <h3 className="font-serif text-2xl text-[#171717] font-normal">
              Size Information
            </h3>
          </div>
          <button
            onClick={handleClose}
            className="w-8 h-8 rounded-full border border-[#DDD8CE] flex items-center justify-center text-[#171717] hover:bg-[#171717] hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 bg-[#F4F1EA] border border-[#DDD8CE] text-xs text-[#706B64] leading-relaxed">
          Product-specific measurements and fit guidance are not available here. Check the size options and any fit details shown on the product listing, or contact support@trevori.store if you need help.
        </div>
      </div>
    </div>
  );
};
