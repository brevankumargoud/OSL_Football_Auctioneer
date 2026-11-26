import React from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useAuction } from '../context/AuctionContext';

export const Header: React.FC = () => {
  const { user, isAdmin, signOut } = useAuth();
  const { activeSession } = useAuction();
  const navigate = useNavigate();

  const navItems = [
    { label: 'Auction Dashboard', path: '/' },
    { label: 'Live Auction Room', path: '/live' },
    { label: 'Teams & Squads', path: '/teams' },
    { label: 'History & Unsold', path: '/history' },
    { label: 'Auction Setup', path: '/setup' },
  ];

  const handleSignOut = async () => {
    await signOut();
    navigate('/login');
  };

  return (
    <header className="fixed top-0 left-0 w-full z-50 bg-[#101418]/95 backdrop-blur-md border-b border-surface-border">
      <div className="h-16 w-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-6">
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
              <span className="font-mono text-xs text-on-surface-muted uppercase tracking-widest font-medium hidden 2xl:inline">
                // {activeSession?.season_label || '2025-26 SEASON'}
              </span>
            </div>
          </div>
        </NavLink>

        {/* Navigation Tabs - Clean, comfortably spread, no scrollbar */}
        <nav className="flex items-center justify-center gap-2 sm:gap-3 lg:gap-4 font-headline">
          {navItems.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                isActive
                  ? 'px-4 py-2 font-headline text-sm uppercase font-bold bg-accent text-accent-text rounded-md shadow-[0_0_14px_rgba(199,243,107,0.3)] whitespace-nowrap tracking-wider transition-all duration-150'
                  : 'px-4 py-2 font-headline text-sm uppercase font-semibold text-on-surface-muted hover:text-white hover:bg-surface-card/70 rounded-md whitespace-nowrap tracking-wider transition-all duration-150'
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        {/* Authenticated Admin Badge & Sign Out Button */}
        <div className="shrink-0 flex items-center gap-3">
          {user && (
            <div
              title={`Authenticated Administrator: ${user.email}`}
              className="hidden lg:flex items-center gap-1.5 bg-accent/10 border border-accent/30 text-accent px-3 py-1.5 rounded-md text-xs font-mono font-medium"
            >
              <span className="material-symbols-outlined text-sm text-accent">verified_user</span>
              <span className="truncate max-w-[160px] font-headline font-bold uppercase tracking-wider">
                {isAdmin ? 'ADMIN' : 'USER'}: {user.email?.split('@')[0]}
              </span>
            </div>
          )}

          <button
            onClick={handleSignOut}
            title="Sign out of auction engine"
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-surface-dark hover:bg-surface-card-hover border border-surface-border text-on-surface-muted hover:text-primary rounded-md text-xs font-headline uppercase tracking-wider font-semibold transition-all group"
          >
            <span className="material-symbols-outlined text-sm text-on-surface-muted group-hover:text-red-400 transition-colors">
              logout
            </span>
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </div>
    </header>
  );
};
