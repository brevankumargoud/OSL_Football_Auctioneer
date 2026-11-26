import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuction } from '../context/AuctionContext';
import { ResetAuctionDataModal } from '../components/ResetAuctionDataModal';

export const AuctionDashboard: React.FC = () => {
  const { state, activeSession, isLoading } = useAuction();
  const [showFullResetModal, setShowFullResetModal] = useState(false);
  const [resetToast, setResetToast] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const isDraftUnstarted = !activeSession || activeSession.status === 'draft';
  const auctionablePlayers = isDraftUnstarted
    ? []
    : state.players.filter((p) => !p.isCaptain && !p.isRetained);
  const soldCount = auctionablePlayers.filter((p) => p.status === 'sold').length;
  const unsoldCount = isDraftUnstarted ? 0 : state.unsoldQueue.length;
  const awaitingCount = auctionablePlayers.filter((p) => p.status === 'available').length;
  const completionPercent =
    auctionablePlayers.length > 0
      ? Math.round((soldCount / auctionablePlayers.length) * 100)
      : 0;

  const poolAPlayers = auctionablePlayers.filter((p) => p.pool === 'Pool A');
  const poolAProcessed = poolAPlayers.filter((p) => p.status !== 'available').length;
  const poolAPercent =
    poolAPlayers.length > 0 ? Math.round((poolAProcessed / poolAPlayers.length) * 100) : 0;

  const poolBPlayers = auctionablePlayers.filter((p) => p.pool === 'Pool B');
  const poolBProcessed = poolBPlayers.filter((p) => p.status !== 'available').length;
  const poolBPercent =
    poolBPlayers.length > 0 ? Math.round((poolBProcessed / poolBPlayers.length) * 100) : 0;

  const activeStage = activeSession?.active_stage || 'pool_a';

  // Recent completed sales from history (only sold lots)
  const recentSales = isDraftUnstarted
    ? []
    : state.history.filter((h) => h.outcome === 'sold').slice(0, 5);

  return (
    <main className="w-full pt-16 flex-1 bg-surface">
      {resetToast && (
        <div className="fixed top-20 right-6 z-50 bg-[#C7F36B] text-[#101418] px-4 py-2.5 rounded-lg shadow-lg font-mono text-sm font-bold flex items-center gap-2 animate-bounce">
          <span className="material-symbols-outlined text-lg">check_circle</span>
          <span>{resetToast}</span>
        </div>
      )}

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 flex flex-col gap-8">
        {resetError && (
          <div className="bg-red-500/15 border border-red-500/40 text-red-300 px-4 py-3 rounded-xl font-mono text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-base text-red-400">error</span>
              <span>{resetError}</span>
            </div>
            <button
              type="button"
              onClick={() => setResetError(null)}
              className="text-red-300 hover:text-white"
              aria-label="Dismiss error"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          </div>
        )}

        {/* 2. CLEAN TITLE & STATUS */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-2 border-b border-surface-border">
          <div>
            <h1 className="font-headline text-4xl sm:text-5xl font-extrabold uppercase tracking-tight text-primary leading-none">
              Auction Dashboard
            </h1>
            <p className="font-body text-base text-on-surface-muted mt-2 flex items-center gap-2">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-accent animate-pulse"></span>
              <span>
                {activeSession && activeSession.status !== 'draft'
                  ? `${activeSession.title} • Status: ${activeSession.status.toUpperCase()}`
                  : isLoading
                  ? 'Loading active auction session...'
                  : 'Auction Not Started — Configure in Auction Setup'}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setResetError(null);
                setShowFullResetModal(true);
              }}
              className="inline-flex items-center gap-2 bg-red-600/15 hover:bg-red-600/25 border border-red-500/50 text-red-300 px-4 py-2.5 rounded-md font-label-caps text-base font-bold uppercase tracking-wider transition-all duration-150 active:scale-95"
            >
              <span className="material-symbols-outlined text-[18px]">restart_alt</span>
              <span>Reset Auction Data</span>
            </button>
            <Link
              to="/live"
              className="inline-flex items-center gap-2 bg-accent hover:bg-accent-hover text-accent-text px-5 py-2.5 rounded-md font-label-caps text-lg font-bold uppercase tracking-wider transition-all duration-150 shadow-md hover:shadow-[0_0_16px_rgba(199,243,107,0.35)] active:scale-95"
            >
              <span>Enter Live Auction</span>
              <span className="material-symbols-outlined text-[20px]">arrow_forward</span>
            </Link>
          </div>
        </div>

        {/* 3. CORE SUMMARY FIGURES (3 Clean Stats Cards Only) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {/* Players Sold */}
          <div className="bg-surface-card rounded-xl p-6 border border-surface-border shadow-sm flex flex-col justify-between hover-card-elevate transition-all duration-150">
            <span className="font-label-caps text-base uppercase tracking-wider text-on-surface-muted font-bold">
              Players Sold
            </span>
            <div className="mt-4 flex items-baseline justify-between">
              <span className="font-headline text-5xl font-extrabold text-primary">
                {String(soldCount).padStart(2, '0')}
              </span>
              <span className="font-mono text-xs px-2.5 py-1 rounded bg-accent/15 text-accent font-semibold uppercase">
                {completionPercent}% Completed
              </span>
            </div>
          </div>

          {/* Awaiting Auction */}
          <div className="bg-surface-card rounded-xl p-6 border border-surface-border shadow-sm flex flex-col justify-between hover-card-elevate transition-all duration-150">
            <span className="font-label-caps text-base uppercase tracking-wider text-on-surface-muted font-bold">
              Awaiting Auction
            </span>
            <div className="mt-4 flex items-baseline justify-between">
              <span className="font-headline text-5xl font-extrabold text-primary">
                {String(awaitingCount).padStart(2, '0')}
              </span>
              <span className="font-mono text-xs text-on-surface-muted">Lots In Queue</span>
            </div>
          </div>

          {/* Currently Unsold (live) -> Final Unsold Players (stopped/concluded) */}
          <div className="bg-surface-card rounded-xl p-6 border border-surface-border shadow-sm flex flex-col justify-between hover-card-elevate transition-all duration-150">
            <span className="font-label-caps text-base uppercase tracking-wider text-on-surface-muted font-bold">
              {activeSession?.status === 'completed' || activeStage === 'concluded'
                ? 'Final Unsold Players'
                : 'Currently Unsold'}
            </span>
            <div className="mt-4 flex items-baseline justify-between">
              <span className="font-headline text-5xl font-extrabold text-error-subtle">
                {String(unsoldCount).padStart(2, '0')}
              </span>
              <span className="font-mono text-xs px-2.5 py-1 rounded bg-error-bg text-error-subtle font-semibold uppercase">
                {activeSession?.status === 'completed' || activeStage === 'concluded'
                  ? 'Final Unsold Roster'
                  : 'Queued For Re-entry'}
              </span>
            </div>
          </div>
        </div>

        {/* 4. TOURNAMENT POOL PROGRESS */}
        <div className="bg-surface-card rounded-xl p-6 border border-surface-border shadow-sm flex flex-col gap-5">
          <h2 className="font-headline text-2xl font-bold uppercase tracking-tight text-primary">
            Tournament Pool Progress
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Pool A */}
            <div className="bg-surface-subtle p-5 rounded-lg border border-surface-border flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-label-caps text-base uppercase font-bold text-accent">
                    Pool A
                  </span>
                  <span className="px-2 py-0.5 rounded text-xs font-mono bg-accent/15 text-accent font-bold uppercase">
                    {activeStage === 'pool_a'
                      ? 'Active'
                      : activeStage === 'pool_a_unsold'
                      ? 'Unsold Round'
                      : 'Completed'}
                  </span>
                </div>
                <h3 className="font-headline text-xl font-bold text-primary uppercase mt-1">
                  Experienced Squad
                </h3>
                <p className="font-body text-sm text-on-surface-muted mt-1">
                  {poolAProcessed} of {poolAPlayers.length} Auctioned
                </p>
              </div>
              <div className="mt-4">
                <div className="w-full bg-surface-border h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-accent h-full rounded-full transition-all"
                    style={{ width: `${poolAPercent}%` }}
                  ></div>
                </div>
                <div className="flex justify-between font-mono text-xs text-on-surface-muted mt-2">
                  <span>{poolAProcessed} Auctioned</span>
                  <span>{poolAPlayers.length - poolAProcessed} Remaining</span>
                </div>
              </div>
            </div>

            {/* Pool B */}
            <div className={`bg-surface-subtle p-5 rounded-lg border border-surface-border flex flex-col justify-between ${activeStage === 'pool_b' ? '' : 'opacity-85'}`}>
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-label-caps text-base uppercase font-bold text-on-surface-muted">
                    Pool B
                  </span>
                  <span className="px-2 py-0.5 rounded text-xs font-mono bg-surface-border text-on-surface-muted font-bold uppercase">
                    {activeStage === 'pool_b'
                      ? 'Active'
                      : activeStage === 'pool_b_unsold'
                      ? 'Unsold Round'
                      : activeStage === 'pool_a' || activeStage === 'pool_a_unsold'
                      ? 'Upcoming'
                      : 'Completed'}
                  </span>
                </div>
                <h3 className="font-headline text-xl font-bold text-primary uppercase mt-1">
                  Eligible Prospects
                </h3>
                <p className="font-body text-sm text-on-surface-muted mt-1">
                  {poolBPlayers.length} Players Registered
                </p>
              </div>
              <div className="mt-4">
                <div className="w-full bg-surface-border h-2 rounded-full overflow-hidden">
                  <div className="bg-accent h-full rounded-full transition-all" style={{ width: `${poolBPercent}%` }}></div>
                </div>
                <div className="flex justify-between font-mono text-xs text-on-surface-muted mt-2">
                  <span>{poolBProcessed} Auctioned</span>
                  <span>{poolBPlayers.length - poolBProcessed} Remaining</span>
                </div>
              </div>
            </div>

            {/* Unsold Clearance Round */}
            <div
              className={`bg-surface-subtle p-5 rounded-lg border border-surface-border flex flex-col justify-between ${
                activeStage === 'pool_a_unsold' || activeStage === 'pool_b_unsold'
                  ? ''
                  : 'opacity-85'
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-label-caps text-base uppercase font-bold text-error-subtle">
                    Clearance Rounds
                  </span>
                  <span className="px-2 py-0.5 rounded text-xs font-mono bg-surface-border text-on-surface-muted font-bold uppercase">
                    {activeStage === 'pool_a_unsold'
                      ? 'Pool A Unsold'
                      : activeStage === 'pool_b_unsold'
                      ? 'Pool B Unsold'
                      : activeStage === 'concluded'
                      ? 'Concluded'
                      : 'Queued'}
                  </span>
                </div>
                <h3 className="font-headline text-xl font-bold text-primary uppercase mt-1">
                  Pool Unsold Rounds
                </h3>
                <p className="font-body text-sm text-on-surface-muted mt-1">
                  {unsoldCount} Unsold Players
                </p>
              </div>
              <div className="mt-4">
                <div className="w-full bg-surface-border h-2 rounded-full overflow-hidden">
                  <div className="bg-error-subtle h-full rounded-full" style={{ width: unsoldCount > 0 ? '100%' : '0%' }}></div>
                </div>
                <div className="flex justify-between font-mono text-xs text-on-surface-muted mt-2">
                  <span>
                    {activeStage === 'pool_a_unsold'
                      ? 'Pool A Unsold Active'
                      : activeStage === 'pool_b_unsold'
                      ? 'Pool B Unsold Active'
                      : activeStage === 'concluded'
                      ? 'Auction Concluded'
                      : 'Runs After Each Pool'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 5. TEAM BUDGETS OVERVIEW */}
        <div className="bg-surface-card rounded-xl p-6 border border-surface-border shadow-sm flex flex-col gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-headline text-2xl font-bold uppercase tracking-tight text-primary">
                Team Budgets Overview
              </h2>
              <p className="font-body text-sm text-on-surface-muted flex items-center gap-2">
                <span className="inline-block w-2.5 h-2.5 rounded-full bg-accent animate-pulse"></span>
                <span>Authoritative PostgreSQL Purse Balances</span>
              </p>
            </div>
            <div className="flex items-center gap-4 font-mono text-xs text-on-surface-muted">
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 bg-accent rounded-sm"></span> Spent
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 bg-surface-border rounded-sm"></span> Remaining
              </span>
            </div>
          </div>

          {isDraftUnstarted ? (
            <div className="py-8 px-4 text-center border border-dashed border-surface-border rounded-lg bg-surface-subtle/50 font-mono text-xs text-on-surface-muted">
              Team budgets and rosters will appear here once the auction session is started from Auction Setup.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            {state.teams.map((team) => {
              const spentPercent = Math.min(
                100,
                Math.round((team.spentPurse / team.initialPurse) * 100)
              );
              return (
                <div
                  key={team.id}
                  className="bg-surface-subtle p-5 rounded-lg border border-surface-border flex flex-col justify-between gap-4 hover-card-elevate transition-all duration-150"
                >
                  <div>
                    <div className="flex items-start justify-between">
                      <div>
                        <h3 className="font-headline text-xl font-bold text-primary uppercase leading-tight">
                          {team.name}
                        </h3>
                        <span className="font-mono text-xs text-on-surface-muted">
                          Starting: ₹{team.initialPurse.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-surface-border text-primary">
                        {team.squadCount} Players
                      </span>
                    </div>
                    <div className="mt-4 space-y-1">
                      <div className="flex justify-between text-sm">
                        <span className="text-on-surface-muted">Spent:</span>
                        <span className="font-mono font-medium text-primary">
                          ₹{team.spentPurse.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-on-surface-muted">Remaining:</span>
                        <span className="font-mono font-bold text-accent">
                          ₹{team.remainingPurse.toLocaleString('en-IN')}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <div className="w-full bg-surface-border h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-accent h-full rounded-full transition-all"
                        style={{ width: `${spentPercent}%` }}
                      ></div>
                    </div>
                  </div>
                </div>
              );
            })}
            </div>
          )}
        </div>

        {/* 6. RECENT COMPLETED SALES */}
        <div className="bg-surface-card rounded-xl p-6 border border-surface-border shadow-sm flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h2 className="font-headline text-2xl font-bold uppercase tracking-tight text-primary">
              Recent Completed Sales
            </h2>
            <span className="font-mono text-xs text-on-surface-muted">
              {activeSession ? activeSession.season_label : 'Active Session'}
            </span>
          </div>
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-surface-border text-on-surface-muted font-mono text-xs uppercase">
                  <th className="py-3 px-4 font-semibold">Lot #</th>
                  <th className="py-3 px-4 font-semibold">Player Name</th>
                  <th className="py-3 px-4 font-semibold">Pool</th>
                  <th className="py-3 px-4 font-semibold">Winning Team</th>
                  <th className="py-3 px-4 font-semibold text-right">Final Price</th>
                  <th className="py-3 px-4 font-semibold text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border font-body text-sm">
                {recentSales.length > 0 ? (
                  recentSales.map((sale) => (
                    <tr key={sale.id} className="hover:bg-surface-subtle/60 transition-colors">
                      <td className="py-3.5 px-4 font-mono font-bold text-accent">
                        #{String(sale.lotNumber).padStart(3, '0')}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-primary">{sale.playerName}</td>
                      <td className="py-3.5 px-4 font-mono text-xs text-on-surface-muted">
                        {sale.pool}
                      </td>
                      <td className="py-3.5 px-4 text-on-surface">{sale.winningTeam}</td>
                      <td className="py-3.5 px-4 text-right font-mono font-bold text-accent">
                        ₹{sale.finalPrice?.toLocaleString('en-IN')}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-on-surface-muted">
                        {sale.time}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="py-8 text-center font-mono text-xs text-on-surface-muted">
                      No completed sales recorded in this session yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ResetAuctionDataModal
        isOpen={showFullResetModal}
        onClose={() => setShowFullResetModal(false)}
        onSuccess={(deletedPhotoCount) => {
          setResetToast(
            `Fresh Auction Day Reset complete (${deletedPhotoCount} photo(s) cleaned).`
          );
          setTimeout(() => setResetToast(null), 4000);
        }}
        onError={(msg) => setResetError(msg)}
      />
    </main>
  );
};
