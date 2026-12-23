import React from 'react';
import { useLocation, useNavigate, useOutlet } from 'react-router-dom';
import { AnimatePresence } from 'motion/react';
import { useAuth } from '../context/AuthContext';
import { useAuction } from '../context/AuctionContext';
import { PageTransition } from './PageTransition';
import { Footer } from './Footer';
import { TeamLogo } from './TeamLogo';

/**
 * CaptainLayout
 * Isolated layout for authenticated franchise captains.
 * Contains NO administrator navigation tabs, NO admin badge, and NO unrelated
 * application controls—rendering only the captain's identity strip, Sign Out,
 * and the read-only Teams & Squads view.
 */
export const CaptainLayout: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const currentOutlet = useOutlet();
  const { captainProfile, signOut } = useAuth();
  const { state, activeSession } = useAuction();

  const myTeam = state.teams.find((t) => t.id === captainProfile?.teamId);
  const captainPhotoUrl = myTeam?.captainPhotoUrl || '';
  const captainName = captainProfile?.captainName || myTeam?.captainName || 'Captain';
  const teamName = captainProfile?.teamName || myTeam?.name || 'Franchise';
  const initials = captainName
    .split(' ')
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleSignOut = async () => {
    await signOut();
    navigate('/login');
  };

  return (
    <div className="bg-[#101418] text-[#F4F5F0] min-h-screen flex flex-col font-sans selection:bg-[#C7F36B] selection:text-[#101418]">
      <header className="fixed top-0 left-0 w-full z-50 bg-[#101418]/95 backdrop-blur-md border-b border-surface-border">
        <div className="h-16 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-8 h-8 rounded bg-[#C7F36B] flex items-center justify-center font-headline font-black text-xl text-[#101418] shadow-[0_0_10px_rgba(199,243,107,0.3)]">
              <span className="material-symbols-outlined text-lg text-[#101418]">sports_soccer</span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="font-headline text-lg font-bold tracking-wider text-primary uppercase">
                OSL TEAMS PORTAL
              </span>
              <span className="font-mono text-xs text-on-surface-muted uppercase tracking-widest hidden md:inline">
                // {activeSession?.season_label || '2025-26 SEASON'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {captainProfile && (
              <div className="flex items-center gap-2.5 bg-surface-card border border-surface-border px-2.5 py-1 rounded-lg">
                {captainPhotoUrl ? (
                  <img
                    src={captainPhotoUrl}
                    alt={captainName}
                    className="w-7 h-7 rounded-full object-cover object-top border border-accent/50 shrink-0"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-surface-dark border border-accent/40 flex items-center justify-center font-headline text-xs font-bold text-accent shrink-0">
                    {initials}
                  </div>
                )}
                <div className="hidden sm:flex items-center gap-2 leading-tight">
                  <div className="flex flex-col">
                    <span className="font-headline text-xs font-bold uppercase tracking-wider text-text-warm">
                      {captainName}
                    </span>
                    <span className="font-mono text-[10px] text-accent uppercase">
                      {teamName}
                    </span>
                  </div>
                  <TeamLogo
                    logoUrl={myTeam?.logoUrl}
                    teamName={teamName}
                    shortCode={myTeam?.shortCode}
                    sizeClass="w-7 h-7"
                    roundedClass="rounded-md"
                    textClass="text-[9px]"
                  />
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handleSignOut}
              title="Sign out of captain portal"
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

      <AnimatePresence mode="wait" initial={false}>
        <PageTransition key={location.pathname} className="flex-1 flex flex-col">
          {currentOutlet}
        </PageTransition>
      </AnimatePresence>
      <Footer />
    </div>
  );
};
