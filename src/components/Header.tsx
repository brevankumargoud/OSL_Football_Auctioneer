import React from 'react';
import { NavLink } from 'react-router-dom';

export const Header: React.FC = () => {
  const navItems = [
    { label: 'Auction Dashboard', path: '/' },
    { label: 'Live Auction Room', path: '/live' },
    { label: 'Teams & Squads', path: '/teams' },
    { label: 'History & Unsold', path: '/history' },
    { label: 'Auction Setup', path: '/setup' },
  ];

  return (
    <header className="fixed top-0 left-0 w-full z-50 bg-[#101418]/95 backdrop-blur-md border-b border-surface-border">
      <div className="h-16 w-full max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between gap-6">
        {/* Brand Logo & Title */}
        <NavLink to="/" className="flex items-center gap-3 shrink-0 hover:opacity-90 transition-opacity group">
          <div className="w-8 h-8 rounded bg-[#C7F36B] flex items-center justify-center font-headline font-black text-xl text-[#101418] shadow-[0_0_10px_rgba(199,243,107,0.3)] group-hover:scale-105 transition-transform">
            <span className="material-symbols-outlined text-lg text-[#101418]">sports_soccer</span>
          </div>
          <div className="flex flex-col">
            <div className="flex items-baseline gap-2">
              <span className="font-headline text-lg font-bold tracking-wider text-primary uppercase group-hover:text-accent-hover transition-colors">
                OSL AUCTION ENGINE
              </span>
              <span className="font-mono text-xs text-on-surface-muted uppercase tracking-widest font-medium hidden sm:inline">
                // 2025-26 SEASON
              </span>
            </div>
          </div>
        </NavLink>

        {/* Navigation Tabs */}
        <nav className="flex items-center gap-1 sm:gap-2 overflow-x-auto py-1 custom-scrollbar font-headline">
          {navItems.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                isActive
                  ? 'px-3 py-1.5 font-headline text-sm uppercase font-bold bg-accent text-accent-text rounded shadow-[0_0_12px_rgba(199,243,107,0.25)] whitespace-nowrap transition-all duration-150'
                  : 'px-3 py-1.5 font-headline text-sm uppercase font-medium text-on-surface-muted hover:text-white hover:bg-surface-card/60 rounded transition-all duration-150 whitespace-nowrap'
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  );
};
