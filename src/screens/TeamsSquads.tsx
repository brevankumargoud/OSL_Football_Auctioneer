import React, { useState, useEffect } from 'react';
import { useAuction } from '../context/AuctionContext';
import { Player } from '../types';

export const TeamsSquads: React.FC = () => {
  const { state, allSquadMembersForTeam } = useAuction();
  const [selectedTeamId, setSelectedTeamId] = useState<string>('ongole-guardians');
  const [inspectedPlayer, setInspectedPlayer] = useState<Player | null>(null);

  const selectedTeam =
    state.teams.find((t) => t.id === selectedTeamId) || state.teams[0];
  const squadMembers = allSquadMembersForTeam(selectedTeam.name);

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

  // Position badge colors matching Stitch template
  const getRoleBadge = (role: string) => {
    switch (role.toLowerCase()) {
      case 'forward':
        return 'bg-red-500/10 text-red-400 border border-red-500/20';
      case 'midfielder':
        return 'bg-blue-500/10 text-blue-400 border border-blue-500/20';
      case 'defender':
        return 'bg-[#10B981]/10 text-[#10B981] border border-[#10B981]/20';
      case 'goalkeeper':
        return 'bg-amber-500/10 text-amber-400 border border-amber-500/20';
      default:
        return 'bg-surface-border text-on-surface-muted border border-surface-border';
    }
  };

  return (
    <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8 animate-page-fade">
      {/* 2. TITLE & CONCISE OVERVIEW */}
      <div className="space-y-1">
        <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
          Teams &amp; Squads
        </h1>
        <p className="text-text-muted text-base">
          Overview of team budgets and acquired squad rosters. Click any player row to inspect their dossier and bid history.
        </p>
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
              {squadMembers.map((member: Player) => {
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
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3">
                        {member.photoUrl ? (
                          <div className="w-8 h-8 rounded bg-background overflow-hidden shrink-0 border border-border-slate/60 group-hover:border-accent-lime/50 transition-colors">
                            <img
                              alt={member.name}
                              className="w-full h-full object-cover"
                              src={member.photoUrl}
                            />
                          </div>
                        ) : (
                          <div className="w-8 h-8 rounded bg-background border border-accent-lime/40 overflow-hidden shrink-0 flex items-center justify-center font-headline font-bold text-accent-lime text-sm group-hover:border-accent-lime transition-colors">
                            {initials}
                          </div>
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-text-warm block group-hover:text-accent-lime transition-colors">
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
                        className={`inline-block px-2.5 py-0.5 rounded text-xs font-mono font-medium ${getRoleBadge(
                          member.role
                        )}`}
                      >
                        {member.role}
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
              })}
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
      {inspectedPlayer && (
        <div
          className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-3 sm:p-4 backdrop-blur-sm animate-modal-backdrop"
          onClick={() => setInspectedPlayer(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Player Dossier"
        >
          <div
            className="bg-surface-card border border-border-slate rounded-xl max-w-2xl w-full shadow-2xl flex flex-col max-h-[85vh] sm:max-h-[88vh] overflow-hidden animate-modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header: Fixed & Accessible */}
            <div className="flex-shrink-0 flex items-center justify-between px-5 sm:px-6 py-4 border-b border-border-slate bg-surface-card">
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

            {/* Stable Player Profile Card: Fixed dimensions and consistent layout across all players */}
            <div className="flex-shrink-0 p-5 sm:p-6 pb-3">
              <div className="bg-surface-dark border border-border-slate rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row items-center sm:items-start gap-5 relative overflow-hidden">
                {/* Player Photo / Avatar */}
                <div className="w-28 h-36 sm:w-32 sm:h-40 rounded-lg bg-surface-card border border-border-slate overflow-hidden shrink-0 shadow relative flex items-center justify-center">
                  {inspectedPlayer.photoUrl ? (
                    <img
                      alt={inspectedPlayer.name}
                      className="w-full h-full object-cover"
                      src={inspectedPlayer.photoUrl}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-surface-card font-headline text-3xl font-bold text-accent-lime">
                      {inspectedPlayer.name
                        .split(' ')
                        .map((n) => n[0])
                        .join('')
                        .slice(0, 2)
                        .toUpperCase()}
                    </div>
                  )}
                  {inspectedPlayer.isCaptain ? (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-accent-lime text-background uppercase tracking-wider">
                      CAPTAIN
                    </span>
                  ) : inspectedPlayer.isRetained ? (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-500/20 text-blue-400 border border-blue-500/30 uppercase tracking-wider">
                      RETAINED
                    </span>
                  ) : (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-surface-dark/90 border border-border-slate text-accent-lime uppercase tracking-wider">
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

                  <h2 className="font-headline text-3xl sm:text-4xl font-extrabold uppercase text-text-warm tracking-tight mt-1 truncate">
                    {inspectedPlayer.name}
                  </h2>

                  <div className="mt-2.5 flex flex-wrap gap-2 items-center justify-center sm:justify-start font-mono text-xs">
                    <span className="bg-surface-card px-3 py-1 rounded border border-border-slate text-text-warm">
                      Position: <strong className="text-accent-lime">{inspectedPlayer.role}</strong>
                    </span>
                    <span className="bg-surface-card px-3 py-1 rounded border border-border-slate text-text-warm">
                      Team: <strong className="text-accent-lime">{inspectedPlayer.winningTeam || selectedTeam.name}</strong>
                    </span>
                  </div>

                  {/* Auction specific stats vs Captain / Retained Status */}
                  {!inspectedPlayer.isCaptain && !inspectedPlayer.isRetained ? (
                    <div className="mt-3 pt-3 border-t border-border-slate/60 flex flex-wrap items-center justify-center sm:justify-start gap-5 font-mono text-xs">
                      <div>
                        <span className="text-text-muted block text-[11px]">BASE PRICE</span>
                        <span className="font-bold text-text-warm text-sm">
                          ₹{inspectedPlayer.basePrice.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div>
                        <span className="text-text-muted block text-[11px]">FINAL SELLING PRICE</span>
                        <span className="font-bold text-accent-lime text-base">
                          ₹{inspectedPlayer.soldPrice?.toLocaleString('en-IN')}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-3 pt-3 border-t border-border-slate/60">
                      <p className="text-xs font-mono text-text-muted">
                        {inspectedPlayer.isCaptain
                          ? 'Team captain — never entered the auction pool. Cost: ₹0 against team purse.'
                          : 'Retained squad member — direct retention before pool launch. Cost: ₹0 against team purse.'}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Chronological Bid History (Only for auctioned players): Bounded Vertically Scrollable Container */}
            {!inspectedPlayer.isCaptain && !inspectedPlayer.isRetained && (
              <div className="flex-1 min-h-0 px-5 sm:px-6 py-2 flex flex-col overflow-hidden">
                <div className="flex items-center justify-between pb-2 flex-shrink-0">
                  <h3 className="font-headline text-lg sm:text-xl font-bold uppercase tracking-wider text-text-warm flex items-center gap-2">
                    <span className="material-symbols-outlined text-accent-lime text-lg">history</span>
                    Chronological Bid History
                  </h3>
                  <span className="font-mono text-xs text-text-muted">
                    {inspectedPlayer.bidHistory?.length || 0} Recorded Bids
                  </span>
                </div>

                {/* Bounded Scrollable Container */}
                <div className="flex-1 min-h-0 max-h-56 sm:max-h-64 overflow-y-auto custom-scrollbar bg-surface-dark border border-border-slate rounded-lg">
                  {inspectedPlayer.bidHistory && inspectedPlayer.bidHistory.length > 0 ? (
                    <table className="w-full text-left border-collapse text-sm">
                      <thead className="sticky top-0 z-10 bg-[#1C2229] border-b border-border-slate">
                        <tr className="font-headline text-xs text-text-muted uppercase tracking-wider">
                          <th className="py-2.5 px-4 w-14">#</th>
                          <th className="py-2.5 px-4">Bidding Team</th>
                          <th className="py-2.5 px-4">Time</th>
                          <th className="py-2.5 px-4 text-right">Bid Amount</th>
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
                              <td className="py-2.5 px-4 text-text-muted">#{idx + 1}</td>
                              <td className="py-2.5 px-4 text-text-warm font-sans font-semibold">
                                {bid.teamName}
                                {isFinal && (
                                  <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono bg-accent-lime text-background uppercase">
                                    Winning Bid
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-4 text-text-muted">{bid.timestamp}</td>
                              <td
                                className={`py-2.5 px-4 text-right font-bold ${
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

            {/* Modal Actions Footer: Fixed at bottom */}
            <div className="flex-shrink-0 flex items-center justify-end px-5 sm:px-6 py-4 border-t border-border-slate bg-surface-card">
              <button
                type="button"
                onClick={() => setInspectedPlayer(null)}
                className="px-5 py-2 rounded-lg bg-surface-dark border border-border-slate font-mono text-xs uppercase font-bold text-text-warm hover:border-accent-lime hover:text-accent-lime transition-colors"
              >
                Close Dossier
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
