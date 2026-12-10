import React from 'react';

interface TrevoriBrandAvatarProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const TrevoriBrandAvatar: React.FC<TrevoriBrandAvatarProps> = ({
  size = 'md',
  className = '',
}) => {
  const dims =
    size === 'sm'
      ? 'w-7 h-7'
      : size === 'lg'
      ? 'w-11 h-11'
      : 'w-9 h-9';

  const iconDims =
    size === 'sm'
      ? 'w-4 h-4'
      : size === 'lg'
      ? 'w-6 h-6'
      : 'w-5 h-5';

  return (
    <div
      className={`${dims} rounded-full bg-gradient-to-br from-[#171717] via-[#1E293B] to-[#2563EB] p-[1.5px] shadow-[0_3px_12px_rgba(37,99,235,0.22)] shrink-0 ${className}`}
      aria-hidden="true"
    >
      <div className="w-full h-full rounded-full bg-[#171717] flex items-center justify-center text-white relative overflow-hidden">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          className={iconDims}
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M12 2.5L14.2 8.8L20.5 11L14.2 13.2L12 19.5L9.8 13.2L3.5 11L9.8 8.8L12 2.5Z"
            stroke="#60A5FA"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M8.5 7.5H15.5M12 7.5V15.5"
            stroke="#F4F1EA"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
};
