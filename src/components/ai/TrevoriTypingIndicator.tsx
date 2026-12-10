import React from 'react';
import { TrevoriBrandAvatar } from './TrevoriBrandAvatar';

export const TrevoriTypingIndicator: React.FC = () => {
  return (
    <div className="flex items-start gap-2.5 my-3" role="status" aria-live="polite" aria-label="Trevori Style AI is styling a response">
      <TrevoriBrandAvatar size="sm" />
      <div className="px-4 py-3 rounded-2xl rounded-tl-sm bg-white border border-[#DDD8CE] shadow-sm flex items-center gap-2.5">
        <div className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-bounce [animation-delay:-0.3s]" />
          <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-bounce [animation-delay:-0.15s]" />
          <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-bounce" />
        </div>
        <span className="text-[11px] font-sans text-[#706B64]">Curating live options…</span>
      </div>
    </div>
  );
};
