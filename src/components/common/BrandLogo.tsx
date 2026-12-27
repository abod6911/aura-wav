import React from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  introTarget?: 'desktop' | 'mobile';
}

/**
 * Official AURA.WAV 5-bar studio waveform squircle logo matching public/logo.svg & app icons.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 32, className = '', introTarget }) => {
  const radius = Math.max(7, Math.round(size * 0.25));
  return (
    <div
      style={{ width: size, height: size, borderRadius: radius }}
      data-intro-logo-target={introTarget}
      className={`relative shrink-0 overflow-hidden bg-gradient-to-br from-[#1B1B22] via-[#101014] to-[#070709] ring-1 ring-white/[0.1] shadow-sm flex items-center justify-center ${className}`}
      aria-hidden="true"
    >
      <svg
        width={Math.round(size * 0.68)}
        height={Math.round(size * 0.68)}
        viewBox="0 0 44 44"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <rect x="6" y="17" width="4" height="10" rx="2" fill="rgba(255,255,255,0.45)" />
        <rect x="13" y="11" width="4" height="22" rx="2" fill="rgba(255,255,255,0.8)" />
        <rect x="20" y="6" width="4" height="32" rx="2" fill="#FFFFFF" />
        <rect x="27" y="12" width="4" height="20" rx="2" fill="#1DB954" />
        <rect x="34" y="18" width="4" height="8" rx="2" fill="rgba(29,185,84,0.72)" />
      </svg>
    </div>
  );
};
