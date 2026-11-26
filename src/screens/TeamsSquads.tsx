import React, { useState, useEffect } from 'react';
import { useAuction } from '../context/AuctionContext';
import { Player } from '../types';
import { normalizePosition, getPositionBadgeClass } from '../utils/positionUtils';
import { Modal } from '../components/Modal';

export const TeamsSquads: React.FC = () => {
  const {
    state,
    allSquadMembersForTeam,
    isLoading,
    error,
    refreshData,
    activeSession,
  } = useAuction();
  const [selectedTeamId, setSelectedTeamId] = useState<string>('');
  const [inspectedPlayer, setInspectedPlayer] = useState<Player | null>(null);
  const [dossierImgFailed, setDossierImgFailed] = useState<boolean>(false);

  useEffect(() => {
    setDossierImgFailed(false);
  }, [inspectedPlayer?.id, inspectedPlayer?.photoUrl]);

  // Automatically select the first database team UUID once teams load from database
  useEffect(() => {
    if (state.teams.length > 0) {
      if (!selectedTeamId || !state.teams.some((t) => t.id === selectedTeamId)) {
        setSelectedTeamId(state.teams[0].id);
      }
    }
  }, [state.teams, selectedTeamId]);

  const selectedTeam =
    state.teams.find((t) => t.id === selectedTeamId) || state.teams[0];
  const squadMembers = selectedTeam
    ? allSquadMembersForTeam(selectedTeam.id)
    : [];

  // Close dossier on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectedPlayer(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 1. Loading State
  if (isLoading && state.teams.length === 0) {
    return (
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8 animate-page-fade">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            Connecting to Supabase PostgreSQL &amp; retrieving authoritative franchise rosters...
          </p>
        </div>
        <div className="bg-card-slate rounded-xl border border-border-slate p-12 text-center flex flex-col items-center justify-center space-y-4 shadow-xl">
          <div className="w-12 h-12 border-4 border-accent-lime/30 border-t-accent-lime rounded-full animate-spin"></div>
          <div className="font-mono text-sm text-text-warm uppercase tracking-wider">
            Loading team purse balances &amp; squad rosters from Supabase...
          </div>
        </div>
      </main>
    );
  }

  // 2. Error State
  if (error && state.teams.length === 0) {
    return (
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8 animate-page-fade">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            Database Connection Error
          </p>
        </div>
        <div className="bg-red-500/10 border-2 border-red-500/40 rounded-xl p-8 text-center flex flex-col items-center justify-center space-y-4 shadow-xl">
          <span className="material-symbols-outlined text-4xl text-red-400">error</span>
          <h2 className="font-headline text-2xl font-bold text-red-400 uppercase tracking-tight">
            Failed to load database records
          </h2>
          <p className="font-mono text-sm text-text-muted max-w-xl">
            {error}
          </p>
          <button
            type="button"
            onClick={() => refreshData()}
            className="mt-2 px-6 py-2.5 rounded-lg bg-surface-dark border border-red-500/50 hover:border-red-400 font-mono text-xs uppercase font-bold text-red-300 hover:text-white transition-colors"
          >
            Retry Database Connection
          </button>
        </div>
      </main>
    );
  }

  // 3. Empty State (no teams found in active session)
  if (!selectedTeam) {
    return (
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8 animate-page-fade">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            No active franchise rosters found
          </p>
        </div>
        <div className="bg-card-slate rounded-xl border border-border-slate p-12 text-center flex flex-col items-center justify-center space-y-4 shadow-xl">
          <span className="material-symbols-outlined text-4xl text-text-muted">sports_soccer</span>
          <h2 className="font-headline text-2xl font-bold text-text-warm uppercase tracking-tight">
            No Teams Found
          </h2>
          <p className="font-mono text-sm text-text-muted max-w-md">
            No participating teams were found in the current auction session ({activeSession?.season_label || 'Draft'}).
          </p>
          <button
            type="button"
            onClick={() => refreshData()}
            className="mt-2 px-6 py-2.5 rounded-lg bg-surface-dark border border-border-slate hover:border-accent-lime font-mono text-xs uppercase font-bold text-text-warm hover:text-accent-lime transition-colors"
          >
            Refresh Data
          </button>
        </div>
      </main>
    );
  }


  return (
    <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8 animate-page-fade">
      {/* 2. TITLE & CONCISE OVERVIEW */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border-slate/40 pb-4">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            Authoritative database rosters &amp; franchise purse balances. Click any player row to inspect their profile and recorded bid ledger.
          </p>
        </div>
        {activeSession && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-card-slate border border-border-slate self-start sm:self-auto font-mono text-xs text-text-muted shrink-0 shadow-sm">
            <span className="w-2 h-2 rounded-full bg-accent-lime animate-pulse"></span>
            <span className="text-text-warm font-bold uppercase tracking-wider">{activeSession.season_label}</span>
            <span className="text-accent-lime uppercase font-semibold">[{activeSession.status}]</span>
          </div>
        )}
      </div>

      {/* 3. FIVE TEAMS OVERVIEW / SELECTOR */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <span className="font-headline text-sm font-bold uppercase tracking-wider text-text-muted">
            Participating Teams
          </span>
          <span className="font-mono text-xs text-text-muted">Click team to inspect roster</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {state.teams.map((team) => {
            const isSelected = team.id === selectedTeamId;
            return (
              <button
                key={team.id}
                type="button"
                onClick={() => setSelectedTeamId(team.id)}
                className={`team-card text-left p-4 rounded-lg bg-card-slate transition-all duration-150 shadow-md relative hover-card-elevate ${
                  isSelected
                    ? 'border-2 border-accent-lime shadow-[0_0_14px_rgba(199,243,107,0.15)]'
                    : 'border border-border-slate hover:border-text-muted/80'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-headline text-xl font-bold uppercase tracking-tight text-text-warm">
                    {team.name}
                  </h3>
                  {isSelected && <span className="w-2 h-2 rounded-full bg-accent-lime animate-pulse"></span>}
                </div>
                <div className="mb-2 font-mono text-[11px] text-text-muted flex items-center justify-between">
                  <span>Capt: {team.captainName}</span>
                </div>
                <div className="space-y-1.5 font-mono text-xs">
                  <div className="flex justify-between text-text-muted">
                    <span>Start Purse</span>
                    <span className="text-text-warm">
                      ₹{team.initialPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between text-text-muted">
                    <span>Auction Spent</span>
                    <span className="text-text-warm">
                      ₹{team.spentPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-border-slate/60 pt-1">
                    <span className="text-text-muted">Remaining</span>
                    <span
                      className={`font-bold ${
                        isSelected ? 'text-accent-lime' : 'text-text-warm'
                      }`}
                    >
                      ₹{team.remainingPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between text-text-muted pt-0.5">
                    <span>Squad Count</span>
                    <span className="text-text-warm font-semibold">
                      {team.squadCount}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. DETAILED SQUAD ROSTER (for selected team) */}
      <section className="bg-card-slate rounded-lg border border-border-slate overflow-hidden shadow-lg">
        {/* Squad Header Banner */}
        <div className="p-5 sm:p-6 border-b border-border-slate flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-headline text-2xl sm:text-3xl font-bold uppercase tracking-tight text-text-warm">
                {selectedTeam.name}
              </h2>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-accent-lime text-background uppercase">
                Active Selection
              </span>
            </div>
            <p className="text-text-muted text-sm mt-0.5">
              Official squad roster • Click any player row to view profile card &amp; bid log
            </p>
          </div>

          {/* Selected Team Metrics */}
          <div className="flex flex-wrap items-center gap-4 sm:gap-6 font-mono text-sm">
            <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50">
              <span className="text-text-muted text-xs block">START PURSE</span>
              <span className="font-bold text-text-warm text-base">
                ₹{selectedTeam.initialPurse.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50">
              <span className="text-text-muted text-xs block">TOTAL SPENT</span>
              <span className="font-bold text-text-warm text-base">
                ₹{selectedTeam.spentPurse.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50">
              <span className="text-text-muted text-xs block">REMAINING PURSE</span>
              <span className="font-bold text-accent-lime text-base">
                ₹{selectedTeam.remainingPurse.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50">
              <span className="text-text-muted text-xs block">SQUAD SIZE</span>
              <span className="font-bold text-text-warm text-base">
                {squadMembers.length} Players
              </span>
            </div>
          </div>
        </div>

        {/* Clean, Compact Acquired Players Table (Clickable Rows - Simplified without Inspect column) */}
        <div className="w-full overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#1C2229] border-b border-border-slate font-headline text-xs text-text-muted tracking-wider uppercase">
                <th className="py-3 px-5">Player Name</th>
                <th className="py-3 px-5">Role / Position</th>
                <th className="py-3 px-5">Pool</th>
                <th className="py-3 px-5 text-right">Final Sale Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-slate/50 text-sm">
              {squadMembers.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center font-mono text-xs text-text-muted">
                    No athletes currently assigned to this franchise squad in the active tournament session.
                  </td>
                </tr>
              ) : (
                squadMembers.map((member: Player) => {
                const initials = member.name
                  .split(' ')
                  .map((n) => n[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase();

                return (
                  <tr
                    key={member.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`Inspect ${member.name}`}
                    onClick={() => setInspectedPlayer(member)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setInspectedPlayer(member);
                      }
                    }}
                    className={`cursor-pointer transition-all duration-150 group hover:bg-[#202730] focus:outline-none focus:bg-[#202730] ${
                      member.isCaptain ? 'bg-accent-lime/5' : ''
                    }`}
                  >
                    <td className="py-3 sm:py-3.5 px-5">
                      <div className="flex items-center gap-3.5">
                        {/* Enlarged Player Photo for Team Roster Inspection */}
                        {member.photoUrl ? (
                          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-background overflow-hidden shrink-0 border-2 border-border-slate group-hover:border-accent-lime transition-all shadow-md">
                            <img
                              alt={member.name}
                              className="w-full h-full object-cover object-top"
                              src={member.photoUrl}
                            />
                          </div>
                        ) : (
                          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-background border-2 border-accent-lime/40 overflow-hidden shrink-0 flex items-center justify-center font-headline font-bold text-accent-lime text-base sm:text-lg group-hover:border-accent-lime transition-colors shadow-md">
                            {initials}
                          </div>
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-text-warm block group-hover:text-accent-lime transition-colors text-sm sm:text-base">
                              {member.name}
                            </span>
                            {member.isCaptain && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-accent-lime text-background uppercase tracking-wider">
                                CAPTAIN
                              </span>
                            )}
                            {member.isRetained && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/20 uppercase tracking-wider">
                                RETAINED
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-xs text-text-subtle">
                            {member.dept || 'Core Franchise'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-5">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded text-xs font-mono font-medium ${getPositionBadgeClass(
                          member.role
                        )}`}
                      >
                        {normalizePosition(member.role)}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 font-mono text-xs text-text-muted">
                      {member.isCaptain
                        ? 'Core Franchise'
                        : member.isRetained
                        ? 'Retention Slot'
                        : member.pool}
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono">
                      {member.isCaptain ? (
                        <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold bg-card-slate-light text-text-muted border border-border-slate">
                          — (Team Captain)
                        </span>
                      ) : member.isRetained ? (
                        <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold bg-card-slate-light text-text-muted border border-border-slate">
                          RETAINED (₹0)
                        </span>
                      ) : (
                        <span className="font-semibold text-text-warm group-hover:text-accent-lime transition-colors">
                          ₹{member.soldPrice?.toLocaleString('en-IN') || '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        </div>

        {/* Total Squad Spending Summary */}
        <div className="p-4 sm:p-5 bg-[#1C2229] border-t border-border-slate flex flex-col sm:flex-row items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-2 text-text-muted text-xs font-mono">
            <span className="material-symbols-outlined text-accent-lime text-base">touch_app</span>
            <span>CLICK ANY ROW TO INSPECT PLAYER PROFILE &amp; RECORDED BID HISTORY</span>
          </div>
          <div className="flex items-center gap-4 font-mono">
            <span className="text-text-muted text-xs uppercase">Total Auction Spent:</span>
            <span className="text-lg font-bold text-accent-lime">
              ₹{selectedTeam.spentPurse.toLocaleString('en-IN')}
            </span>
          </div>
        </div>
      </section>

      {/* PLAYER CARD & BID HISTORY DOSSIER MODAL */}
      <Modal
        isOpen={Boolean(inspectedPlayer)}
        onClose={() => setInspectedPlayer(null)}
        maxWidthClass="max-w-2xl"
        ariaLabel="Player Dossier"
      >
        {inspectedPlayer && (
          <>
            {/* Modal Header: Fixed & Compact */}
            <div className="flex-shrink-0 flex items-center justify-between px-5 py-3 border-b border-border-slate bg-surface-card">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-accent-lime animate-pulse"></span>
                <span className="font-mono text-xs uppercase font-bold text-text-muted tracking-widest">
                  PLAYER DOSSIER &amp; AUCTION RECORD
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPlayer(null)}
                className="w-8 h-8 rounded-lg bg-surface-dark border border-border-slate flex items-center justify-center text-text-muted hover:text-white hover:border-accent-lime transition-colors"
                aria-label="Close Dossier"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            {/* Scrollable Body: Ensures Profile + Bid History fit comfortably at 100% zoom */}
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 sm:p-5 space-y-4">
              <div className="bg-surface-dark border border-border-slate rounded-xl p-3.5 sm:p-4 flex flex-col sm:flex-row items-center sm:items-stretch gap-4 relative overflow-hidden">
                {/* Compact Player Photo / Avatar */}
                <div className="w-28 h-32 sm:w-36 sm:h-40 rounded-xl bg-surface-card border-2 border-border-slate overflow-hidden shrink-0 shadow-xl relative flex items-center justify-center">
                  {inspectedPlayer.photoUrl && !dossierImgFailed ? (
                    <img
                      alt={inspectedPlayer.name}
                      className="w-full h-full object-cover object-top"
                      src={inspectedPlayer.photoUrl}
                      onError={() => setDossierImgFailed(true)}
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center bg-surface-card font-headline text-3xl sm:text-4xl font-bold text-accent-lime">
                      <span className="material-symbols-outlined text-4xl opacity-30 mb-0.5">person</span>
                      <span>
                        {inspectedPlayer.name
                          .split(' ')
                          .map((n) => n[0])
                          .join('')
                          .slice(0, 2)
                          .toUpperCase()}
                      </span>
                    </div>
                  )}
                  {inspectedPlayer.isCaptain ? (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-accent-lime text-background uppercase tracking-wider shadow">
                      CAPTAIN
                    </span>
                  ) : inspectedPlayer.isRetained ? (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-500/20 text-blue-400 border border-blue-500/30 uppercase tracking-wider shadow">
                      RETAINED
                    </span>
                  ) : (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-surface-dark/90 border border-border-slate text-accent-lime uppercase tracking-wider shadow">
                      LOT #{inspectedPlayer.lotNumber}
                    </span>
                  )}
                </div>

                {/* Player Details */}
                <div className="flex-1 min-w-0 flex flex-col justify-center text-center sm:text-left">
                  <span className="font-mono text-xs uppercase tracking-wider text-accent-lime font-bold">
                    {inspectedPlayer.isCaptain
                      ? 'Franchise Captain'
                      : inspectedPlayer.isRetained
                      ? 'Retained Player (Direct Assignment)'
                      : `Auctioned Athlete • ${inspectedPlayer.pool}`}
                  </span>

                  <h2 className="font-headline text-2xl sm:text-3xl font-extrabold uppercase text-text-warm tracking-tight mt-0.5 truncate">
                    {inspectedPlayer.name}
                  </h2>

                  <div className="mt-2 flex flex-wrap gap-2 items-center justify-center sm:justify-start font-mono text-xs">
                    <span className="bg-surface-card px-2.5 py-1 rounded border border-border-slate text-text-warm">
                      Position: <strong className="text-accent-lime">{inspectedPlayer.role}</strong>
                    </span>
                    <span className="bg-surface-card px-2.5 py-1 rounded border border-border-slate text-text-warm">
                      Team: <strong className="text-accent-lime">{inspectedPlayer.winningTeam || selectedTeam.name}</strong>
                    </span>
                  </div>

                  {/* Auction specific stats vs Captain / Retained Status */}
                  {!inspectedPlayer.isCaptain && !inspectedPlayer.isRetained ? (
                    <div className="mt-2.5 pt-2.5 border-t border-border-slate/60 flex flex-wrap items-center justify-center sm:justify-start gap-5 font-mono text-xs">
                      <div>
                        <span className="text-text-muted block text-[10px]">BASE PRICE</span>
                        <span className="font-bold text-text-warm text-sm">
                          ₹{inspectedPlayer.basePrice.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div>
                        <span className="text-text-muted block text-[10px]">FINAL SELLING PRICE</span>
                        <span className="font-bold text-accent-lime text-base">
                          ₹{inspectedPlayer.soldPrice?.toLocaleString('en-IN')}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 pt-2.5 border-t border-border-slate/60">
                      <p className="text-xs font-mono text-text-muted">
                        {inspectedPlayer.isCaptain
                          ? 'Team captain — never entered the auction pool. Cost: ₹0 against team purse.'
                          : 'Retained squad member — direct retention before pool launch. Cost: ₹0 against team purse.'}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Chronological Bid History (Only for auctioned players) */}
              {!inspectedPlayer.isCaptain && !inspectedPlayer.isRetained && (
                <div className="flex flex-col">
                  <div className="flex items-center justify-between pb-2">
                    <h3 className="font-headline text-lg font-bold uppercase tracking-wider text-text-warm flex items-center gap-2">
                      <span className="material-symbols-outlined text-accent-lime text-lg">history</span>
                      Chronological Bid History
                    </h3>
                    <span className="font-mono text-xs text-text-muted">
                      {inspectedPlayer.bidHistory?.length || 0} Recorded Bids
                    </span>
                  </div>

                  <div className="max-h-56 overflow-y-auto custom-scrollbar bg-surface-dark border border-border-slate rounded-lg">
                    {inspectedPlayer.bidHistory && inspectedPlayer.bidHistory.length > 0 ? (
                      <table className="w-full text-left border-collapse text-sm">
                        <thead className="sticky top-0 z-10 bg-[#1C2229] border-b border-border-slate">
                          <tr className="font-headline text-xs text-text-muted uppercase tracking-wider">
                            <th className="py-2 px-4 w-14">#</th>
                            <th className="py-2 px-4">Bidding Team</th>
                            <th className="py-2 px-4">Time</th>
                            <th className="py-2 px-4 text-right">Bid Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-slate/40 font-mono text-xs">
                          {inspectedPlayer.bidHistory.map((bid, idx) => {
                            const isFinal = idx === inspectedPlayer.bidHistory!.length - 1;
                            return (
                              <tr
                                key={bid.id}
                                className={`transition-colors ${
                                  isFinal ? 'bg-accent-lime/10 font-bold' : 'hover:bg-card-slate/50'
                                }`}
                              >
                                <td className="py-2 px-4 text-text-muted">#{idx + 1}</td>
                                <td className="py-2 px-4 text-text-warm font-sans font-semibold">
                                  {bid.teamName}
                                  {isFinal && (
                                    <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono bg-accent-lime text-background uppercase">
                                      Winning Bid
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-4 text-text-muted">{bid.timestamp}</td>
                                <td
                                  className={`py-2 px-4 text-right font-bold ${
                                    isFinal ? 'text-accent-lime text-sm' : 'text-text-warm'
                                  }`}
                                >
                                  ₹{bid.bidAmount.toLocaleString('en-IN')}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <div className="p-4 text-center font-mono text-xs text-text-muted">
                        Opening lot concluded at base price (₹{inspectedPlayer.basePrice.toLocaleString('en-IN')}).
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Modal Actions Footer: Fixed at bottom */}
            <div className="flex-shrink-0 flex items-center justify-end px-5 py-3 border-t border-border-slate bg-surface-card">
              <button
                type="button"
                onClick={() => setInspectedPlayer(null)}
                className="px-5 py-2 rounded-lg bg-surface-dark border border-border-slate font-mono text-xs uppercase font-bold text-text-warm hover:border-accent-lime hover:text-accent-lime transition-colors"
              >
                Close Dossier
              </button>
            </div>
          </>
        )}
      </Modal>
    </main>
  );
};
