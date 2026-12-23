import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuction } from '../context/AuctionContext';
import { normalizePosition, getPositionBadgeClass } from '../utils/positionUtils';
import { TeamLogo } from '../components/TeamLogo';

export const AuctionHistoryUnsold: React.FC = () => {
  const { state, activeSession } = useAuction();
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'sold' | 'unsold'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const isDraftUnstarted = !activeSession || activeSession.status === 'draft';
  const displayedHistory = isDraftUnstarted ? [] : state.history;

  const unsoldCount = displayedHistory.filter((h) => h.outcome === 'unsold').length;
  const soldCount = displayedHistory.filter((h) => h.outcome === 'sold').length;

  const teamNames = state.teams.map((t) => t.name).filter(Boolean);
  const teamByName = new Map(state.teams.map((t) => [t.name.trim().toLowerCase(), t]));
  const formattedTeamsList =
    !isDraftUnstarted && teamNames.length > 0
      ? teamNames.length === 1
        ? teamNames[0]
        : `${teamNames.slice(0, -1).join(', ')}, and ${teamNames[teamNames.length - 1]}`
      : 'the participating franchises';

  // Filtered history based on outcome pills and search query
  const filteredHistory = displayedHistory.filter((item) => {
    const matchesOutcome =
      outcomeFilter === 'all' || item.outcome === outcomeFilter;
    const q = searchQuery.toLowerCase().trim();
    const pos = normalizePosition(item.role).toLowerCase();
    const matchesSearch =
      q === '' ||
      item.playerName.toLowerCase().includes(q) ||
      (item.winningTeam && item.winningTeam.toLowerCase().includes(q)) ||
      (item.role && item.role.toLowerCase().includes(q)) ||
      pos.includes(q);
    return matchesOutcome && matchesSearch;
  });

  if (isDraftUnstarted) {
    return (
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-24 pb-12 flex items-center justify-center">
        <div className="bg-surface-card border border-surface-border rounded-2xl p-10 max-w-xl w-full text-center flex flex-col items-center gap-4 shadow-xl">
          <div className="w-16 h-16 rounded-full bg-[#101418] border border-surface-border flex items-center justify-center text-accent-lime">
            <span className="material-symbols-outlined text-3xl">history</span>
          </div>
          <h1 className="font-display text-3xl sm:text-4xl font-extrabold uppercase text-white tracking-tight">
            Auction Has Not Started Yet
          </h1>
          <p className="font-mono text-sm text-text-muted leading-relaxed">
            Settled lots, winning franchises, and unsold clearance records will appear here once you start the auction session in Auction Setup.
          </p>
          <Link
            to="/setup"
            className="mt-2 px-6 py-3 rounded-lg bg-accent-lime hover:bg-lime-dim text-[#101418] font-display text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md"
          >
            <span className="material-symbols-outlined text-xl">settings</span>
            <span>Go to Auction Setup</span>
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="w-full pt-20 pb-16 flex-1 px-4 sm:px-6 max-w-[1760px] mx-auto">
      {/* 2. TITLE & SUBTITLE */}
      <div className="py-6 flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-surface-border/50">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-4xl sm:text-5xl font-extrabold uppercase tracking-tight text-white leading-none">
              Auction History &amp; Unsold Records
            </h1>
            {activeSession && !isDraftUnstarted && (
              <span className="px-3 py-1 rounded-lg bg-surface-card border border-surface-border font-mono text-xs font-bold uppercase text-accent-lime">
                {activeSession.title}
              </span>
            )}
          </div>
          <p className="font-body text-text-muted text-base mt-2 max-w-4xl">
            Official transaction ledger of settled bouts across {state.teams.length} {state.teams.length === 1 ? 'franchise' : 'franchises'}: {formattedTeamsList}. Use filters to view sold lots or queued unsold records.
          </p>
        </div>

        {/* Status indicator badges */}
        <div className="flex items-center gap-3 shrink-0 font-mono text-xs">
          <div className="bg-surface-card px-3.5 py-2 rounded-lg border border-surface-border/60 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-accent-lime"></span>
            <span className="text-text-muted uppercase">Sold:</span>
            <span className="font-bold text-accent-lime text-sm">{soldCount}</span>
          </div>
          <div className="bg-surface-card px-3.5 py-2 rounded-lg border border-surface-border/60 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-accent-amber"></span>
            <span className="text-text-muted uppercase">Unsold:</span>
            <span className="font-bold text-accent-amber text-sm">{unsoldCount}</span>
          </div>
        </div>
      </div>

      {/* AUCTION HISTORY VIEW */}
      <div className="mt-6 space-y-5" id="view-history">
        {/* Search & Outcome Filter Toolbar: The sole controls for filtering */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 bg-surface-card p-3 rounded-xl border border-surface-border/60 shadow-sm">
          {/* Search Box */}
          <div className="relative flex-1 min-w-[260px]">
            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-[18px]">
              search
            </span>
            <input
              className="w-full bg-surface-dark text-text-main placeholder:text-text-muted/60 pl-9 pr-3 py-2 text-sm rounded-lg border border-surface-border/60 focus:border-accent-lime focus:outline-none transition-colors"
              placeholder="Search by player, team, or position..."
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {/* Outcome Filter Pills (All / Sold / Unsold) */}
          <div className="flex items-center gap-1.5 shrink-0 bg-surface-dark p-1 rounded-lg border border-surface-border/40 font-display text-xs font-bold uppercase tracking-wider">
            <button
              type="button"
              onClick={() => setOutcomeFilter('all')}
              className={`outcome-pill px-3 py-1.5 rounded-md transition-all duration-150 ${
                outcomeFilter === 'all'
                  ? 'bg-surface-card text-white font-bold shadow-sm border border-surface-border/80'
                  : 'text-text-muted hover:text-white'
              }`}
            >
              All ({state.history.length})
            </button>
            <button
              type="button"
              onClick={() => setOutcomeFilter('sold')}
              className={`outcome-pill px-3 py-1.5 rounded-md transition-all duration-150 ${
                outcomeFilter === 'sold'
                  ? 'bg-surface-card text-accent-lime font-bold shadow-sm border border-accent-lime/30'
                  : 'text-text-muted hover:text-white'
              }`}
            >
              Sold ({soldCount})
            </button>
            <button
              type="button"
              onClick={() => setOutcomeFilter('unsold')}
              className={`outcome-pill px-3 py-1.5 rounded-md transition-all duration-150 ${
                outcomeFilter === 'unsold'
                  ? 'bg-surface-card text-accent-amber font-bold shadow-sm border border-accent-amber/30'
                  : 'text-text-muted hover:text-white'
              }`}
            >
              Unsold ({unsoldCount})
            </button>
          </div>
        </div>

        {/* 4. AUCTION HISTORY TABLE */}
        <div className="bg-surface-card rounded-xl border border-surface-border/60 overflow-hidden shadow-lg">
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full text-left border-collapse" id="historyTable">
              <thead>
                <tr className="border-b border-surface-border/70 bg-surface-dark/70 text-text-muted font-display text-xs uppercase tracking-wider">
                  <th className="py-3 px-4 font-bold">Lot #</th>
                  <th className="py-3 px-4 font-bold">Player Name</th>
                  <th className="py-3 px-4 font-bold">Position</th>
                  <th className="py-3 px-4 font-bold">Pool</th>
                  <th className="py-3 px-4 font-bold">Outcome</th>
                  <th className="py-3 px-4 font-bold">Winning Team</th>
                  <th className="py-3 px-4 font-bold text-right">Final Price</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border/40 font-body text-sm text-text-main">
                {filteredHistory.length > 0 ? (
                  filteredHistory.map((item) => {
                    const isSold = item.outcome === 'sold';
                    const normPosition = normalizePosition(item.role);
                    return (
                      <tr
                        key={item.id}
                        className={`history-row transition-colors duration-150 ${
                          isSold
                            ? 'hover:bg-surface-card-hover'
                            : 'bg-accent-amber/5 hover:bg-accent-amber/10'
                        }`}
                      >
                        <td
                          className={`py-3.5 px-4 font-display text-lg font-bold ${
                            isSold ? 'text-white' : 'text-accent-amber'
                          }`}
                        >
                          #{String(item.lotNumber).padStart(2, '0')}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-white">
                          {item.playerName}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded text-xs font-mono font-medium ${getPositionBadgeClass(
                              normPosition
                            )}`}
                          >
                            {normPosition}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-surface-dark text-text-muted border border-surface-border/60">
                            {item.pool}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          {isSold ? (
                            <span className="inline-flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 rounded bg-accent-lime/15 text-accent-lime border border-accent-lime/30">
                              <span className="w-1.5 h-1.5 rounded-full bg-accent-lime"></span>
                              Sold
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 rounded bg-accent-amber/15 text-accent-amber border border-accent-amber/30">
                              <span className="w-1.5 h-1.5 rounded-full bg-accent-amber"></span>
                              Unsold
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {isSold ? (
                            <div className="flex items-center gap-2">
                              {item.winningTeam && (
                                <TeamLogo
                                  logoUrl={teamByName.get(item.winningTeam.trim().toLowerCase())?.logoUrl}
                                  teamName={item.winningTeam}
                                  shortCode={teamByName.get(item.winningTeam.trim().toLowerCase())?.shortCode}
                                  sizeClass="w-7 h-7"
                                  roundedClass="rounded-md"
                                  textClass="text-[9px]"
                                />
                              )}
                              <span className="font-display font-bold uppercase tracking-wide text-white">
                                {item.winningTeam}
                              </span>
                            </div>
                          ) : (
                            <span className="font-mono text-xs bg-surface-dark px-2 py-0.5 rounded border border-surface-border/60 text-accent-amber">
                              Queued Final Round
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-3.5 px-4 text-right font-mono ${
                            isSold
                              ? 'font-bold text-accent-lime text-base'
                              : 'text-text-muted'
                          }`}
                        >
                          {isSold ? `₹ ${item.finalPrice?.toLocaleString('en-IN')}` : '—'}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-text-muted font-mono text-sm">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <span className="material-symbols-outlined text-3xl text-text-muted/60">
                          search_off
                        </span>
                        <span>No auction transaction records match your search criteria.</span>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setOutcomeFilter('all');
                          }}
                          className="mt-2 text-xs text-accent-lime underline hover:opacity-80"
                        >
                          Reset Filters
                        </button>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Ledger Footer */}
          <div className="px-4 py-3 bg-surface-dark/50 border-t border-surface-border/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs font-mono text-text-muted">
            <span>
              Displaying {filteredHistory.length} of {state.history.length} logged records
            </span>
            <span className="text-accent-lime flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-accent-lime"></span>
              Live records automatically update when lots are concluded
            </span>
          </div>
        </div>
      </div>
    </main>
  );
};
