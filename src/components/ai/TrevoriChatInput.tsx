import React, { useState, useRef, useEffect } from 'react';
import { Send, Image as ImageIcon, X } from 'lucide-react';

interface TrevoriChatInputProps {
  onSendMessage: (text: string, imageAttachment?: string) => void;
  isLoading?: boolean;
  placeholder?: string;
}

const ROTATING_HINTS = [
  'Outfit for a college party...',
  'Find oversized black tees...',
  'Shop under ₹1,500...',
  'What size fits a 40" chest?',
  'Similar piece in black?',
];

export const TrevoriChatInput: React.FC<TrevoriChatInputProps> = ({
  onSendMessage,
  isLoading = false,
  placeholder,
}) => {
  const [text, setText] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [hintIndex, setHintIndex] = useState(0);

  useEffect(() => {
    if (placeholder) return;
    const interval = setInterval(() => {
      setHintIndex((prev) => (prev + 1) % ROTATING_HINTS.length);
    }, 4500);
    return () => clearInterval(interval);
  }, [placeholder]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = text.trim();
    if ((!trimmed && !attachedImage) || isLoading) return;

    onSendMessage(
      trimmed || (attachedImage ? 'Analyze this outfit inspiration and find matches' : ''),
      attachedImage || undefined
    );
    setText('');
    setAttachedImage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      if (event.target?.result) {
        setAttachedImage(event.target.result as string);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="shrink-0 bg-white border-t border-[#DDD8CE] px-3 pt-2.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] sm:p-3.5">
      {attachedImage && (
        <div className="mb-2 flex items-center gap-2 bg-[#EFF6FF] p-2 rounded-xl border border-blue-200 w-fit max-w-full">
          <img
            src={attachedImage}
            alt="Upload preview"
            className="w-10 h-10 object-cover rounded-lg border border-blue-200 shrink-0"
          />
          <div className="text-[11px] min-w-0">
            <span className="font-bold text-[#171717] block">Photo attached</span>
            <span className="text-[#706B64]">Press Send to match catalog looks</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setAttachedImage(null);
              if (fileInputRef.current) fileInputRef.current.value = '';
            }}
            className="min-w-[32px] min-h-[32px] rounded-full text-slate-500 hover:text-rose-600 hover:bg-white flex items-center justify-center cursor-pointer"
            aria-label="Remove attached photo"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-end gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleImageSelect}
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isLoading}
          className="min-w-[42px] min-h-[42px] p-2.5 rounded-xl border border-[#DDD8CE] text-[#706B64] hover:text-[#2563EB] hover:border-[#2563EB] hover:bg-[#EFF6FF] transition-colors shrink-0 cursor-pointer flex items-center justify-center disabled:opacity-50"
          title="Search by outfit photo"
          aria-label="Attach outfit photo"
        >
          <ImageIcon className="w-4 h-4" />
        </button>

        <div className="relative flex-1 min-w-0">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 108)}px`;
            }}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              setTimeout(() => {
                textareaRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
              }, 250);
            }}
            placeholder={placeholder || ROTATING_HINTS[hintIndex]}
            aria-label="Message Trevori Style AI"
            className="w-full resize-none py-2.5 px-3.5 bg-[#FBF9F5] focus:bg-white border border-[#DDD8CE] focus:border-[#2563EB] rounded-2xl text-base sm:text-sm text-[#171717] placeholder-[#706B64]/80 focus:outline-none transition-colors leading-snug"
          />
        </div>

        <button
          type="submit"
          disabled={(!text.trim() && !attachedImage) || isLoading}
          className={`min-w-[42px] min-h-[42px] p-2.5 rounded-xl transition-all shrink-0 flex items-center justify-center ${
            (!text.trim() && !attachedImage) || isLoading
              ? 'bg-[#F4F1EA] text-slate-400 cursor-not-allowed'
              : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-[0_2px_10px_rgba(37,99,235,0.28)] active:scale-95 cursor-pointer'
          }`}
          title="Send message"
          aria-label="Send message"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
