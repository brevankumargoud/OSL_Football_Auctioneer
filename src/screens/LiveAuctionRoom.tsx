import React, { useState, useEffect } from 'react';
import { useAuction } from '../context/AuctionContext';

export const LiveAuctionRoom: React.FC = () => {
  const { state, dispatch } = useAuction();

  // Find the current active lot player (if any)
  const currentLot = state.currentLotId
    ? state.players.find((p) => p.id === state.currentLotId) || null
    : null;

  // Local state for bid input and modal
  const [bidInputValue, setBidInputValue] = useState<string>('10,500');
  const [modalAction, setModalAction] = useState<'SOLD' | 'UNSOLD' | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  // Close modal on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalAction(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Sync bid input whenever a new lot is drawn or bid changes
  useEffect(() => {
    if (currentLot) {
      const nextSuggested = state.currentBid + (state.currentBid >= 10000 ? 2500 : 1000);
      setBidInputValue(nextSuggested.toLocaleString('en-IN'));
    }
  }, [currentLot?.id, state.currentBid]);

  // Quick increment handler
  const handleAddIncrement = (val: number) => {
    const numeric = parseInt(bidInputValue.replace(/,/g, ''), 10) || state.currentBid;
    const newVal = numeric + val;
    setBidInputValue(newVal.toLocaleString('en-IN'));
  };

  // Record Bid handler
  const handleRecordBid = () => {
    if (!currentLot) return;
    const numeric = parseInt(bidInputValue.replace(/,/g, ''), 10);
    if (isNaN(numeric) || numeric <= state.currentBid) {
      alert(
        `Bid amount must be greater than current bid (₹${state.currentBid.toLocaleString(
          'en-IN'
        )}).`
      );
      return;
    }
    dispatch({
      type: 'RECORD_BID',
      payload: { amount: numeric, team: state.selectedBiddingTeam },
    });
    // Auto increment next bid field
    setBidInputValue((numeric + (numeric >= 20000 ? 5000 : 2500)).toLocaleString('en-IN'));
    showFeedback(`Bid recorded: ₹${numeric.toLocaleString('en-IN')} by ${state.selectedBiddingTeam}`);
  };

  const showFeedback = (msg: string) => {
    setFeedbackMessage(msg);
    setTimeout(() => setFeedbackMessage(null), 3000);
  };

  // Confirm hammer action
  const handleConfirmAction = () => {
    if (!modalAction || !currentLot) return;

    if (modalAction === 'SOLD') {
      const winningTeam = state.leadingTeam || state.selectedBiddingTeam;
      dispatch({
        type: 'MARK_SOLD',
        payload: {
          team: winningTeam,
          amount: state.currentBid,
        },
      });
      showFeedback(`Lot #${currentLot.lotNumber} (${currentLot.name}) marked SOLD to ${winningTeam}!`);
    } else {
      dispatch({
        type: 'MARK_UNSOLD',
      });
      showFeedback(`Lot #${currentLot.lotNumber} (${currentLot.name}) marked UNSOLD and queued.`);
    }

    setModalAction(null);
  };

  // Remaining eligible counts in active pool
  const remainingPoolA = state.players.filter(
    (p) => p.pool === 'Pool A' && p.status === 'available'
  ).length;

  const remainingPoolB = state.players.filter(
    (p) => p.pool === 'Pool B' && p.status === 'available'
  ).length;

  const remainingUnsold = state.unsoldQueue.length;

  // Determine stage flags
  const isPoolAComplete = state.activePool === 'Pool A' && remainingPoolA === 0 && !currentLot;
  const allRegularComplete =
    (isPoolAComplete || state.activePool === 'Pool B') &&
    remainingPoolA === 0 &&
    remainingPoolB === 0 &&
    !currentLot;
  const isAuctionFinished =
    allRegularComplete &&
    state.activePool === 'Unsold' &&
    remainingUnsold === 0 &&
    !currentLot;

  return (
    <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-20 pb-12 flex flex-col gap-6 animate-page-fade">
      {/* Toast Feedback Notification */}
      {feedbackMessage && (
        <div className="fixed top-20 right-6 z-50 bg-[#C7F36B] text-[#101418] px-4 py-2.5 rounded-lg shadow-lg font-mono text-sm font-bold flex items-center gap-2 animate-bounce">
          <span className="material-symbols-outlined text-lg">check_circle</span>
          <span>{feedbackMessage}</span>
        </div>
      )}

      {/* POOL PROGRESSION / TRANSITION BANNERS */}
      {isPoolAComplete && remainingPoolB > 0 && (
        <div className="bg-surface-card border-2 border-accent-lime/60 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-lg bg-gradient-to-r from-surface-card to-[#1d261e]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-accent-lime/15 border border-accent-lime flex items-center justify-center text-accent-lime shrink-0">
              <span className="material-symbols-outlined text-2xl">verified</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-heading text-2xl font-bold uppercase text-white tracking-wide">
                  Pool A Completed
                </span>
                <span className="px-2 py-0.5 rounded bg-accent-lime/20 text-accent-lime font-mono text-xs font-bold uppercase">
                  All 36 Auctioned
                </span>
              </div>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                All Tier-1 Pool A candidates have concluded. Advance to Pool B when ready.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'PROCEED_TO_POOL_B' })}
            className="px-6 py-3 rounded-lg bg-accent-lime hover:bg-lime-dim text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md shrink-0"
          >
            <span>Proceed to Pool B</span>
            <span className="material-symbols-outlined text-xl">arrow_forward</span>
          </button>
        </div>
      )}

      {allRegularComplete && state.activePool !== 'Unsold' && remainingUnsold > 0 && (
        <div className="bg-surface-card border-2 border-amber-accent/60 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-lg bg-gradient-to-r from-surface-card to-[#292218]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-accent/15 border border-amber-accent flex items-center justify-center text-amber-accent shrink-0">
              <span className="material-symbols-outlined text-2xl">history</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-heading text-2xl font-bold uppercase text-white tracking-wide">
                  Regular Pools Concluded
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-accent/20 text-amber-accent font-mono text-xs font-bold uppercase">
                  {remainingUnsold} Unsold Queued
                </span>
              </div>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                Pool A and Pool B regular lots are finished. Launch final unsold clearance auction when ready.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'START_UNSOLD_AUCTION' })}
            className="px-6 py-3 rounded-lg bg-amber-accent hover:opacity-90 text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md shrink-0"
          >
            <span className="material-symbols-outlined text-xl">gavel</span>
            <span>Start Unsold Auction</span>
          </button>
        </div>
      )}

      {isAuctionFinished && (
        <div className="bg-surface-card border-2 border-green-accent/60 rounded-xl p-5 flex items-center justify-between gap-4 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-green-accent/15 border border-green-accent flex items-center justify-center text-green-accent shrink-0">
              <span className="material-symbols-outlined text-2xl">trophy</span>
            </div>
            <div>
              <span className="font-heading text-2xl font-bold uppercase text-white tracking-wide">
                Auction Completed
              </span>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                All pools and unsold rounds have concluded. Check Teams &amp; Squads for finalized rosters.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Top Section: Player Focus / Empty State & Highest Bid (Left) + Auctioneer Controls (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT: Player Focus OR Clean Empty State (Cols 1-7) */}
        <div className="lg:col-span-7 flex flex-col gap-6">
          {currentLot ? (
            /* 2. ACTIVE PLAYER FOCUS CARD */
            <div className="bg-surface-card border-2 border-lime-accent/50 rounded-xl p-6 shadow-md transition-all">
              <div className="flex items-center justify-between pb-4 border-b border-border-subtle flex-wrap gap-2">
                <div className="flex items-center gap-3">
                  <span className="font-heading font-black text-2xl text-lime-accent bg-[#18201a] border border-lime-accent/30 px-3 py-0.5 rounded">
                    LOT #{currentLot.lotNumber}
                  </span>
                  <span className="font-mono text-xs font-semibold px-2.5 py-1 bg-surface-dark border border-border-subtle rounded text-text-warm uppercase">
                    {state.activePool === 'Unsold' ? 'Unsold Clearance' : `${currentLot.pool} Candidate`}
                  </span>
                </div>
                <div className="font-mono text-xs text-text-muted">
                  BASE PRICE:{' '}
                  <span className="font-bold text-text-warm text-sm">
                    ₹{currentLot.basePrice.toLocaleString('en-IN')}
                  </span>
                  <span className="text-xs text-lime-accent font-mono ml-1">(Configurable)</span>
                </div>
              </div>

              <div className="mt-5 flex flex-col sm:flex-row items-center sm:items-start gap-6">
                <div className="w-36 h-44 rounded-lg bg-surface-dark border border-border-subtle overflow-hidden shrink-0 shadow relative">
                  {currentLot.photoUrl ? (
                    <img
                      alt={currentLot.name}
                      className="w-full h-full object-cover"
                      src={currentLot.photoUrl}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-[#181E24] text-lime-accent font-heading text-4xl font-bold">
                      {currentLot.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <span className="absolute top-2 left-2 bg-surface-dark/90 border border-border-subtle font-mono text-[10px] uppercase font-bold text-lime-accent px-1.5 py-0.5 rounded">
                    DEMO LOT
                  </span>
                </div>
                <div className="flex flex-col justify-center text-center sm:text-left flex-1">
                  <div className="flex items-center gap-2 justify-center sm:justify-start flex-wrap">
                    <span className="font-mono text-xs uppercase tracking-wider text-lime-accent font-semibold">
                      {state.activePool === 'Unsold'
                        ? 'Final Unsold Clearance'
                        : `Demonstration Lot • ${currentLot.pool}`}
                    </span>
                  </div>
                  <h1 className="font-heading text-4xl sm:text-5xl font-extrabold uppercase tracking-tight text-text-warm mt-1">
                    {currentLot.name}
                  </h1>

                  <div className="mt-3 flex flex-wrap gap-2 items-center justify-center sm:justify-start font-mono text-xs">
                    <span className="bg-surface-dark px-3 py-1 rounded border border-border-subtle text-text-warm">
                      Position:{' '}
                      <strong className="text-lime-accent">
                        {currentLot.roleDetail || currentLot.role}
                      </strong>
                    </span>

                    <span className="bg-surface-dark px-3 py-1 rounded border border-border-subtle text-text-warm">
                      Base Price:{' '}
                      <strong className="text-lime-accent">
                        ₹{currentLot.basePrice.toLocaleString('en-IN')}
                      </strong>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* CLEAR EMPTY STATE WITH DRAW NEXT PLAYER BUTTON */
            <div className="bg-surface-card border border-border-subtle rounded-xl p-8 shadow-sm flex flex-col items-center justify-center text-center min-h-[300px] relative overflow-hidden">
              <div className="absolute top-3 left-4 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-accent-lime animate-pulse"></span>
                <span className="font-mono text-xs uppercase text-text-muted font-bold tracking-wider">
                  ACTIVE STAGE: {state.activePool === 'Unsold' ? 'FINAL UNSOLD ROUND' : state.activePool.toUpperCase()}
                </span>
              </div>
              <div className="absolute top-3 right-4 font-mono text-xs text-text-muted">
                {state.activePool === 'Unsold'
                  ? `${remainingUnsold} awaiting clearance`
                  : state.activePool === 'Pool A'
                  ? `${remainingPoolA} eligible in pool`
                  : `${remainingPoolB} eligible in pool`}
              </div>

              <div className="w-16 h-16 rounded-full bg-surface-dark border border-border-subtle flex items-center justify-center text-accent-lime mb-4 shadow-inner">
                <span className="material-symbols-outlined text-3xl">sports_soccer</span>
              </div>

              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold uppercase text-white tracking-tight">
                No Player on the Auction Block
              </h2>
              <p className="font-mono text-sm text-text-muted max-w-md mt-2 mb-6">
                {state.activePool === 'Unsold'
                  ? 'The final clearance round is active. Draw the next unsold candidate in chronological order.'
                  : `Previous lot settled. Draw a random player from ${state.activePool} to commence bidding.`}
              </p>

              {/* DRAW NEXT PLAYER BUTTON */}
              <button
                type="button"
                onClick={() => dispatch({ type: 'DRAW_NEXT_PLAYER' })}
                disabled={
                  (state.activePool === 'Pool A' && remainingPoolA === 0) ||
                  (state.activePool === 'Pool B' && remainingPoolB === 0) ||
                  (state.activePool === 'Unsold' && remainingUnsold === 0)
                }
                className="px-8 py-4 bg-accent-lime hover:bg-lime-dim disabled:opacity-40 disabled:cursor-not-allowed text-surface font-heading text-2xl font-black uppercase tracking-wider rounded-xl transition-all shadow-[0_0_20px_rgba(199,243,107,0.3)] flex items-center gap-3 transform active:scale-95"
              >
                <span className="material-symbols-outlined text-2xl">casino</span>
                <span>Draw Next Player</span>
              </button>
            </div>
          )}

          {/* 3. CURRENT HIGHEST BID DISPLAY */}
          <div className="bg-surface-card border border-border-subtle rounded-xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs uppercase tracking-wider text-text-muted font-semibold">
                Current Highest Bid
              </span>
              <span className={`w-2.5 h-2.5 rounded-full ${currentLot ? 'bg-lime-accent animate-pulse' : 'bg-surface-border'}`}></span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="font-heading text-4xl text-text-muted font-bold">₹</span>
              <span className="font-heading text-6xl sm:text-7xl font-extrabold text-lime-accent tracking-tight leading-none">
                {currentLot ? state.currentBid.toLocaleString('en-IN') : '0'}
              </span>
            </div>
            <div className="pt-3 border-t border-border-subtle flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-lime-accent text-lg">flag</span>
                <span className="font-mono text-sm text-text-muted">Bidding Team:</span>
                <span className="font-heading text-xl sm:text-2xl font-bold uppercase text-text-warm tracking-wide">
                  {currentLot && state.leadingTeam ? state.leadingTeam : 'Awaiting Opening Bid'}&nbsp;
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: 4. AUCTIONEER CONTROLS (Cols 8-12) */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          <div className="bg-surface-card border border-border-subtle rounded-xl p-6 shadow-sm flex flex-col justify-between h-full">
            <div>
              <div className="flex items-center justify-between pb-3 border-b border-border-subtle">
                <h2 className="font-heading text-2xl font-bold uppercase text-text-warm tracking-wide flex items-center gap-2">
                  <span className="material-symbols-outlined text-lime-accent text-xl">gavel</span>
                  Auctioneer Controls
                </h2>
                <span className="font-mono text-xs text-text-muted">
                  {currentLot ? 'Console Active' : 'Standby Mode'}
                </span>
              </div>

              {/* 4a. 5-Team Selector */}
              <div className="mt-4">
                <label className="block font-mono text-xs uppercase font-semibold text-text-muted mb-2">
                  Select Bidding Team:
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                  {state.teams.map((team) => {
                    const isSelected = state.selectedBiddingTeam === team.name;
                    return (
                      <button
                        key={team.id}
                        type="button"
                        onClick={() =>
                          dispatch({ type: 'SELECT_BIDDING_TEAM', payload: team.name })
                        }
                        className={`team-opt w-full text-left p-2.5 rounded bg-surface-dark flex items-center justify-between transition-colors ${
                          isSelected
                            ? 'border-2 border-lime-accent'
                            : 'border border-border-subtle hover:border-lime-accent/50'
                        }`}
                      >
                        <div className="flex flex-col">
                          <div className="flex items-center gap-2">
                            <span
                              className={`font-heading text-lg font-bold uppercase ${
                                isSelected ? 'text-lime-accent' : 'text-text-warm'
                              }`}
                            >
                              {team.name}
                            </span>
                            <span className="text-xs font-mono font-bold text-text-warm bg-surface-card px-1.5 py-0.5 rounded border border-border-subtle">
                              {team.captainName} (C)
                            </span>
                          </div>
                        </div>
                        {isSelected && (
                          <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded status-tag bg-lime-accent text-surface">
                            Selected
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 4b. Numeric Bid Input & Quick Increments */}
              <div className="mt-4">
                <label className="block font-mono text-xs uppercase font-semibold text-text-muted mb-2">
                  New Bid Amount (₹):
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-lg text-text-muted">
                    ₹
                  </span>
                  <input
                    disabled={!currentLot}
                    className="w-full bg-surface-input border border-border-subtle rounded-lg py-2.5 pl-8 pr-4 font-mono text-xl font-bold text-text-warm focus:outline-none focus:border-lime-accent disabled:opacity-40"
                    value={bidInputValue}
                    onChange={(e) => setBidInputValue(e.target.value)}
                    type="text"
                  />
                </div>
                {/* Quick Add Buttons */}
                <div className="grid grid-cols-4 gap-2 mt-2">
                  {[500, 1000, 2500, 5000].map((inc) => (
                    <button
                      key={inc}
                      disabled={!currentLot}
                      type="button"
                      onClick={() => handleAddIncrement(inc)}
                      className="py-2 bg-surface-dark hover:bg-[#20272e] disabled:opacity-40 disabled:cursor-not-allowed border border-border-subtle rounded font-mono text-xs font-bold text-text-warm transition-colors"
                    >
                      +₹{inc.toLocaleString('en-IN')}
                    </button>
                  ))}
                </div>
              </div>

              {/* 4c. Primary Action: Record Bid */}
              <div className="mt-5">
                <button
                  type="button"
                  disabled={!currentLot}
                  onClick={handleRecordBid}
                  className="w-full py-3.5 bg-lime-accent hover:bg-lime-dim disabled:opacity-40 disabled:cursor-not-allowed text-surface font-heading text-2xl font-black uppercase tracking-wider rounded-lg transition-transform active:scale-[0.99] flex items-center justify-center gap-2 shadow"
                >
                  <span className="material-symbols-outlined text-2xl">check</span>
                  <span>Record Bid</span>
                </button>
              </div>
            </div>

            {/* 4d. Hammer Terminal Action Buttons */}
            <div className="pt-5 mt-5 border-t border-border-subtle">
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={!currentLot}
                  onClick={() => setModalAction('SOLD')}
                  className="py-3 px-4 bg-green-accent/15 hover:bg-green-accent/25 disabled:opacity-40 disabled:cursor-not-allowed border border-green-accent/40 text-green-accent font-heading text-xl font-bold uppercase rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-xl">gavel</span>
                  <span>Mark Sold</span>
                </button>
                <button
                  type="button"
                  disabled={!currentLot}
                  onClick={() => setModalAction('UNSOLD')}
                  className="py-3 px-4 bg-amber-accent/15 hover:bg-amber-accent/25 disabled:opacity-40 disabled:cursor-not-allowed border border-amber-accent/40 text-amber-accent font-heading text-xl font-bold uppercase rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-xl">close</span>
                  <span>Mark Unsold</span>
                </button>
              </div>
              <p className="font-mono text-xs text-text-muted text-center mt-2.5">
                {currentLot
                  ? 'Confirming Sold or Unsold concludes the active lot and clears the block.'
                  : 'Controls are on standby until a player is drawn.'}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 5. TEAM BUDGET STRIP */}
      <div className="bg-surface-card border border-border-subtle rounded-xl p-5 shadow-sm">
        <div className="flex items-center justify-between pb-3 border-b border-border-subtle mb-4">
          <h3 className="font-heading text-xl font-bold uppercase tracking-wider text-text-warm flex items-center gap-2">
            <span className="material-symbols-outlined text-lime-accent text-lg">
              account_balance_wallet
            </span>
            Franchise Budgets &amp; Rosters
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {state.teams.map((team) => {
            const isLeading = state.leadingTeam === team.name;
            return (
              <div
                key={team.id}
                className={`bg-surface-dark rounded-lg p-3 relative hover-card-elevate transition-all duration-150 ${
                  isLeading
                    ? 'border-2 border-lime-accent/80 shadow-[0_0_12px_rgba(199,243,107,0.12)]'
                    : 'border border-border-subtle hover:border-text-muted/60'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span
                    className={`font-heading text-lg font-bold uppercase truncate ${
                      isLeading ? 'text-lime-accent' : 'text-text-warm'
                    }`}
                  >
                    {team.name}
                  </span>
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-surface-card border border-border-subtle font-bold text-text-warm">
                    {team.squadCount} Players
                  </span>
                </div>
                <div className="text-xs font-mono text-text-muted mb-2 flex items-center gap-1">
                  <span className="text-lime-accent font-semibold">Captain:</span>{' '}
                  {team.captainName}
                </div>
                <div className="space-y-1 font-mono text-xs">
                  <div className="flex justify-between text-text-muted">
                    <span>Total Purse:</span>
                    <span className="text-text-warm">
                      ₹{team.initialPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between text-text-muted">
                    <span>Spent:</span>
                    <span className="text-amber-accent">
                      ₹{team.spentPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-border-subtle font-bold text-text-warm">
                    <span>Remaining:</span>
                    <span className="text-lime-accent">
                      ₹{team.remainingPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Confirmation Modal */}
      {modalAction && currentLot && (
        <div
          className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-modal-backdrop"
          onClick={() => setModalAction(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-surface-card border border-border-subtle rounded-xl max-w-md w-full p-6 shadow-2xl flex flex-col gap-4 animate-modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <span
                className={`material-symbols-outlined text-3xl ${
                  modalAction === 'SOLD' ? 'text-green-accent' : 'text-amber-accent'
                }`}
              >
                {modalAction === 'SOLD' ? 'gavel' : 'cancel'}
              </span>
              <h3 className="font-heading text-2xl font-bold uppercase text-text-warm">
                {modalAction === 'SOLD' ? 'Confirm Mark Sold' : 'Confirm Mark Unsold'}
              </h3>
            </div>
            <p className="font-mono text-sm text-text-muted leading-relaxed">
              {modalAction === 'SOLD'
                ? `Mark Lot #${currentLot.lotNumber} (${currentLot.name}) as SOLD to ${
                    state.leadingTeam || state.selectedBiddingTeam
                  } for ₹${state.currentBid.toLocaleString('en-IN')}?`
                : `Mark Lot #${currentLot.lotNumber} (${currentLot.name}) as UNSOLD? The player will enter the unsold queue.`}
            </p>
            <div className="flex items-center justify-end gap-3 mt-2">
              <button
                type="button"
                onClick={() => setModalAction(null)}
                className="px-4 py-2 rounded bg-surface-dark border border-border-subtle font-mono text-sm text-text-warm hover:bg-[#20272e] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmAction}
                className={`px-5 py-2 rounded font-heading text-lg font-bold uppercase tracking-wide text-surface transition-all duration-150 active:scale-95 shadow-md ${
                  modalAction === 'SOLD'
                    ? 'bg-green-accent hover:opacity-90 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                    : 'bg-amber-accent hover:opacity-90 shadow-[0_0_12px_rgba(245,158,11,0.25)]'
                }`}
              >
                {modalAction === 'SOLD' ? 'Mark Sold' : 'Mark Unsold'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
