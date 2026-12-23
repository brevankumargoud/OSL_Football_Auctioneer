import React, { useState, useEffect } from 'react';

export function deriveTeamInitials(teamName?: string | null, shortCode?: string | null): string {
  const code = (shortCode || '').trim();
  if (code && !/^T\d+$/i.test(code)) {
    return code.slice(0, 3).toUpperCase();
  }
  const cleaned = (teamName || '').trim();
  if (!cleaned) return 'TM';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .map((w) => w.replace(/[^a-zA-Z0-9]/g, '')[0] || '')
      .join('')
      .slice(0, 3)
      .toUpperCase() || 'TM';
  }
  return words[0].replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'TM';
}

export interface TeamLogoProps {
  logoUrl?: string | null;
  teamName: string;
  shortCode?: string | null;
  sizeClass?: string;
  roundedClass?: string;
  paddingClass?: string;
  imageFit?: 'contain' | 'cover';
  textClass?: string;
  className?: string;
}

/**
 * Dedicated team logo component.
 * Circular crest variants use `imageFit="cover"` with zero padding so the logo
 * completely fills the circle with crisp circular clipping.
 * Falls back strictly to team initials (never to a captain photograph).
 */
export const TeamLogo: React.FC<TeamLogoProps> = ({
  logoUrl,
  teamName,
  shortCode,
  sizeClass = 'w-12 h-12',
  roundedClass = 'rounded-lg',
  paddingClass = 'p-0',
  imageFit = 'contain',
  textClass = 'text-xs',
  className = '',
}) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  const initials = deriveTeamInitials(teamName, shortCode);
  const showImage = Boolean(logoUrl && logoUrl.trim() && !failed);
  const fitClass = imageFit === 'cover' ? 'object-cover object-center' : 'object-contain';

  return (
    <div
      className={`${sizeClass} ${roundedClass} bg-[#11161d] border border-[#343D48] flex items-center justify-center overflow-hidden shrink-0 ${className}`}
      title={teamName}
    >
      {showImage ? (
        <img
          src={logoUrl!}
          alt={`${teamName} logo`}
          onError={() => setFailed(true)}
          className={`w-full h-full ${fitClass} ${paddingClass}`}
        />
      ) : (
        <span
          className={`font-heading font-extrabold tracking-wider text-accent-lime uppercase select-none ${textClass}`}
          aria-label={`${teamName} initials`}
        >
          {initials}
        </span>
      )}
    </div>
  );
};
