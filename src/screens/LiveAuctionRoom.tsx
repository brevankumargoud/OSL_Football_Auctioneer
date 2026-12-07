import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuction } from '../context/AuctionContext';
import { normalizePosition, getPositionBadgeClass } from '../utils/positionUtils';
import { resolvePlayerPhotoUrl } from '../lib/storageService';
import { Modal } from '../components/Modal';
import { PlayerDossierModal } from '../components/PlayerDossierModal';
import { AuctionHistoryItem } from '../types';

export const LiveAuctionRoom: React.FC = () => {
  const {
    state,
    dispatch,
    activeSession,
    drawNextPlayer,
    activeLot,
    markLotSold,
    markLotUnsold,
    recordBid,
    transitionStage,
    stopSession,
    poolAUnsoldQueue,
    poolBUnsoldQueue,
  } = useAuction();

  const [isDrawing, setIsDrawing] = useState<boolean>(false);
  const [isSettling, setIsSettling] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [isStoppingSession, setIsStoppingSession] = useState<boolean>(false);
  const [showStopSessionModal, setShowStopSessionModal] = useState<boolean>(false);
  const [drawError, setDrawError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState<boolean>(false);
  const [inspectedHistoryItem, setInspectedHistoryItem] = useState<AuctionHistoryItem | null>(null);

  // Authoritative current active lot player: derives exclusively from database activeLot
  // No fallback to mock players - if activeLot is null, block remains blank
  const currentLot = activeLot?.player
    ? {
        id: activeLot.player.id,
        lotNumber: activeLot.lotNumber,
        name: activeLot.player.name,
        role: activeLot.player.role,
        roleDetail: activeLot.player.roleDetail || `${activeLot.player.role}`,
        pool: activeLot.player.pool,
        basePrice: activeLot.basePrice,
        dept: activeLot.player.dept || 'OSL Athlete',
        photoUrl: resolvePlayerPhotoUrl(activeLot.player.photoPath, activeLot.player.photoUrl),
        status: 'available' as const,
        isCaptain: false,
        isRetained: false,
      }
    : null;

  useEffect(() => {
    setImgFailed(false);
  }, [currentLot?.id, currentLot?.photoUrl]);

  // PHASE 3: Five most recently auctioned players (both sold and unsold), sorted by finalization time newest first
  const recentlyAuctioned = [...state.history]
    .sort((a, b) => (b.finalizedAt || 0) - (a.finalizedAt || 0))
    .slice(0, 5);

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
    if (currentLot && activeLot) {
      if (!activeLot.leadingTeamId) {
        setBidInputValue(activeLot.basePrice.toLocaleString('en-IN'));
      } else {
        const nextSuggested = state.currentBid + (state.currentBid >= 10000 ? 2500 : 1000);
        setBidInputValue(nextSuggested.toLocaleString('en-IN'));
      }
    }
  }, [currentLot?.id, activeLot?.leadingTeamId, activeLot?.basePrice, state.currentBid]);

  // Quick increment handler
  const handleAddIncrement = (val: number) => {
    const numeric = parseInt(bidInputValue.replace(/,/g, ''), 10) || state.currentBid;
    const newVal = numeric + val;
    setBidInputValue(newVal.toLocaleString('en-IN'));
  };

  // Authoritative database bid recording handler
  const handleRecordBid = async () => {
    if (!currentLot || !activeLot) return;
    setActionError(null);
    const numeric = parseInt(bidInputValue.replace(/,/g, ''), 10);
    if (isNaN(numeric) || numeric <= 0) {
      setActionError('Please enter a valid positive bid amount.');
      return;
    }
    if (activeLot.leadingTeamId && numeric <= state.currentBid) {
      setActionError(
        `Bid amount must be greater than current bid (₹${state.currentBid.toLocaleString('en-IN')}).`
      );
      return;
    }

    const targetTeam = state.teams.find(
      (t) => t.name === state.selectedBiddingTeam || t.id === state.selectedBiddingTeam
    );
    if (!targetTeam) {
      setActionError(`Could not find matching franchise for "${state.selectedBiddingTeam}".`);
      return;
    }

    try {
      await recordBid(activeLot.id, targetTeam.id, numeric);
      setBidInputValue((numeric + (numeric >= 20000 ? 5000 : 2500)).toLocaleString('en-IN'));
      showFeedback(`Bid recorded: ₹${numeric.toLocaleString('en-IN')} by ${targetTeam.name}`);
    } catch (err: any) {
      console.error('Failed to record bid to database:', err);
      setActionError(err.message || 'Failed to record bid to database.');
    }
  };

  const showFeedback = (msg: string) => {
    setFeedbackMessage(msg);
    setTimeout(() => setFeedbackMessage(null), 3000);
  };

  // Authoritative database player draw handler
  const handleDrawNextPlayer = async () => {
    setIsDrawing(true);
    setDrawError(null);
    setActionError(null);
    try {
      const drawn = await drawNextPlayer();
      showFeedback(
        `Lot #${drawn.lotNumber} drawn: ${drawn.player?.name} (Base: ₹${drawn.basePrice.toLocaleString('en-IN')})`
      );
    } catch (err: any) {
      console.error('Failed to draw next player:', err);
      setDrawError(err.message || 'Failed to draw next player.');
    } finally {
      setIsDrawing(false);
    }
  };

  // Authoritative database lot settlement handler (Sold / Unsold)
  const handleConfirmAction = async () => {
    if (!modalAction || !currentLot || !activeLot || isSettling) return;

    setIsSettling(true);
    setActionError(null);
    try {
      if (modalAction === 'SOLD') {
        if (!activeLot.leadingTeamId || !activeLot.leadingTeamName) {
          throw new Error('Cannot mark lot sold: No valid bid has been recorded for this lot.');
        }

        await markLotSold(activeLot.id, activeLot.leadingTeamId, activeLot.currentBid);
        showFeedback(
          `Lot #${currentLot.lotNumber} (${currentLot.name}) marked SOLD to ${activeLot.leadingTeamName} for ₹${activeLot.currentBid.toLocaleString('en-IN')}!`
        );
      } else {
        await markLotUnsold(activeLot.id);
        showFeedback(
          `Lot #${currentLot.lotNumber} (${currentLot.name}) marked UNSOLD and queued.`
        );
      }

      setModalAction(null);
    } catch (err: any) {
      console.error(`Failed to execute ${modalAction} settlement:`, err);
      setActionError(err.message || 'An error occurred during lot settlement.');
      setModalAction(null);
    } finally {
      setIsSettling(false);
    }
  };

  const handleStageTransition = async (
    nextStage: 'pool_a_unsold' | 'pool_b' | 'pool_b_unsold' | 'concluded'
  ) => {
    setIsTransitioning(true);
    setActionError(null);
    try {
      await transitionStage(nextStage);
      showFeedback(`Auction stage transitioned to ${nextStage.replace(/_/g, ' ').toUpperCase()}.`);
    } catch (err: any) {
      setActionError(err.message || 'Failed to transition auction stage.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const handleStopSession = async () => {
    if (isStoppingSession) return;
    setIsStoppingSession(true);
    setActionError(null);
    try {
      await stopSession();
      setShowStopSessionModal(false);
      showFeedback(`Auction session "${activeSession?.title || 'Current'}" stopped and concluded.`);
    } catch (err: any) {
      setActionError(err.message || 'Failed to stop auction session.');
      setShowStopSessionModal(false);
    } finally {
      setIsStoppingSession(false);
    }
  };

  // Remaining eligible counts derived from database-hydrated players & unsold queues
  const remainingPoolA = state.players.filter(
    (p) => !p.isCaptain && !p.isRetained && p.pool === 'Pool A' && p.status === 'available'
  ).length;

  const remainingPoolB = state.players.filter(
    (p) => !p.isCaptain && !p.isRetained && p.pool === 'Pool B' && p.status === 'available'
  ).length;

  const remainingPoolAUnsold = poolAUnsoldQueue.length;
  const remainingPoolBUnsold = poolBUnsoldQueue.length;
  const activeStage = activeSession?.active_stage || 'pool_a';
  const isSessionPausedOrDone =
    activeSession?.status === 'paused' || activeSession?.status === 'completed';

  // Determine stage flags from authoritative session active_stage
  const isPoolAComplete = activeStage === 'pool_a' && remainingPoolA === 0 && !currentLot;
  const isPoolAUnsoldComplete =
    activeStage === 'pool_a_unsold' && remainingPoolAUnsold === 0 && !currentLot;
  const isPoolBComplete = activeStage === 'pool_b' && remainingPoolB === 0 && !currentLot;
  const isPoolBUnsoldComplete =
    activeStage === 'pool_b_unsold' && remainingPoolBUnsold === 0 && !currentLot;
  const isAuctionFinished = activeStage === 'concluded' || activeSession?.status === 'completed';

  if (!activeSession || activeSession.status === 'draft') {
    return (
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-24 pb-12 flex items-center justify-center">
        <div className="bg-surface-card border border-border-subtle rounded-2xl p-10 max-w-xl w-full text-center flex flex-col items-center gap-4 shadow-xl">
          <div className="w-16 h-16 rounded-full bg-surface-dark border border-border-subtle flex items-center justify-center text-accent-lime">
            <span className="material-symbols-outlined text-3xl">hourglass_empty</span>
          </div>
          <h1 className="font-heading text-3xl sm:text-4xl font-extrabold uppercase text-text-warm tracking-tight">
            Auction Has Not Started Yet
          </h1>
          <p className="font-mono text-sm text-text-muted leading-relaxed">
            Configure participating teams, captains, base prices, and staged players in Auction Setup, then click <strong className="text-accent-lime">Start Auction</strong> to launch the live room.
          </p>
          <Link
            to="/setup"
            className="mt-2 px-6 py-3 rounded-lg bg-accent-lime hover:bg-lime-dim text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md"
          >
            <span className="material-symbols-outlined text-xl">settings</span>
            <span>Go to Auction Setup</span>
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="flex-1 max-w-[1600px] w-full mx-auto px-4 sm:px-6 pt-20 pb-12 flex flex-col gap-6">
      {/* Active Session Title Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border-subtle/60">
        <div className="flex items-center gap-2.5">
          <span className="w-2.5 h-2.5 rounded-full bg-accent-lime animate-pulse"></span>
          <span className="font-heading text-xl font-bold uppercase tracking-wide text-text-warm">
            {activeSession.title}
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="font-mono text-xs px-2.5 py-1 rounded bg-surface-card border border-border-subtle text-accent-lime uppercase font-bold">
            {activeSession.status} // {activeStage.replace(/_/g, ' ')}
          </span>
          {!isAuctionFinished && (
            <button
              type="button"
              onClick={() => setShowStopSessionModal(true)}
              className="px-3.5 py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 font-mono text-xs font-bold uppercase flex items-center gap-1.5 transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">stop_circle</span>
              <span>Stop Auction</span>
            </button>
          )}
        </div>
      </div>
      {/* Toast Feedback Notification */}
      {feedbackMessage && (
        <div className="fixed top-20 right-6 z-50 bg-[#C7F36B] text-[#101418] px-4 py-2.5 rounded-lg shadow-lg font-mono text-sm font-bold flex items-center gap-2 animate-bounce">
          <span className="material-symbols-outlined text-lg">check_circle</span>
          <span>{feedbackMessage}</span>
        </div>
      )}

      {/* Action Error Notification */}
      {actionError && (
        <div className="bg-red-500/15 border border-red-500/40 text-red-300 px-4 py-3 rounded-xl font-mono text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-base text-red-400">error</span>
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-red-300 hover:text-white"
            aria-label="Dismiss error"
          >
            <span className="material-symbols-outlined text-base">close</span>
          </button>
        </div>
      )}

      {/* POOL PROGRESSION / TRANSITION BANNERS */}
      {isPoolAComplete && !isAuctionFinished && (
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
                  {remainingPoolAUnsold > 0 ? `${remainingPoolAUnsold} Unsold Queued` : 'All Processed'}
                </span>
              </div>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                {remainingPoolAUnsold > 0
                  ? 'All Tier-1 Pool A candidates have been drawn. Start the Pool A Unsold clearance round before advancing to Pool B.'
                  : 'All Tier-1 Pool A candidates have concluded with no unsold players. Advance to Pool B when ready.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isTransitioning}
            onClick={() => handleStageTransition(remainingPoolAUnsold > 0 ? 'pool_a_unsold' : 'pool_b')}
            className="px-6 py-3 rounded-lg bg-accent-lime hover:bg-lime-dim disabled:opacity-50 text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md shrink-0"
          >
            <span>
              {isTransitioning
                ? 'Transitioning...'
                : remainingPoolAUnsold > 0
                ? 'Start Pool A Unsold'
                : 'Proceed to Pool B'}
            </span>
            <span className="material-symbols-outlined text-xl">
              {remainingPoolAUnsold > 0 ? 'gavel' : 'arrow_forward'}
            </span>
          </button>
        </div>
      )}

      {isPoolAUnsoldComplete && !isAuctionFinished && (
        <div className="bg-surface-card border-2 border-accent-lime/60 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-lg bg-gradient-to-r from-surface-card to-[#1d261e]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-accent-lime/15 border border-accent-lime flex items-center justify-center text-accent-lime shrink-0">
              <span className="material-symbols-outlined text-2xl">verified</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-heading text-2xl font-bold uppercase text-white tracking-wide">
                  Pool A Unsold Completed
                </span>
                <span className="px-2 py-0.5 rounded bg-accent-lime/20 text-accent-lime font-mono text-xs font-bold uppercase">
                  Clearance Done
                </span>
              </div>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                All Pool A unsold candidates have been processed. Advance to Pool B when ready.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isTransitioning}
            onClick={() => handleStageTransition('pool_b')}
            className="px-6 py-3 rounded-lg bg-accent-lime hover:bg-lime-dim disabled:opacity-50 text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md shrink-0"
          >
            <span>{isTransitioning ? 'Transitioning...' : 'Proceed to Pool B'}</span>
            <span className="material-symbols-outlined text-xl">arrow_forward</span>
          </button>
        </div>
      )}

      {isPoolBComplete && !isAuctionFinished && (
        <div className="bg-surface-card border-2 border-amber-accent/60 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-lg bg-gradient-to-r from-surface-card to-[#292218]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-accent/15 border border-amber-accent flex items-center justify-center text-amber-accent shrink-0">
              <span className="material-symbols-outlined text-2xl">history</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-heading text-2xl font-bold uppercase text-white tracking-wide">
                  Pool B Completed
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-accent/20 text-amber-accent font-mono text-xs font-bold uppercase">
                  {remainingPoolBUnsold > 0 ? `${remainingPoolBUnsold} Unsold Queued` : 'All Processed'}
                </span>
              </div>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                {remainingPoolBUnsold > 0
                  ? 'All regular Pool B lots are finished. Start the Pool B Unsold clearance round when ready.'
                  : 'All regular Pool B lots are finished with no unsold players. Conclude the auction session when ready.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isTransitioning}
            onClick={() =>
              handleStageTransition(remainingPoolBUnsold > 0 ? 'pool_b_unsold' : 'concluded')
            }
            className="px-6 py-3 rounded-lg bg-amber-accent hover:opacity-90 disabled:opacity-50 text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md shrink-0"
          >
            <span className="material-symbols-outlined text-xl">
              {remainingPoolBUnsold > 0 ? 'gavel' : 'check_circle'}
            </span>
            <span>
              {isTransitioning
                ? 'Transitioning...'
                : remainingPoolBUnsold > 0
                ? 'Start Pool B Unsold'
                : 'Conclude Auction'}
            </span>
          </button>
        </div>
      )}

      {isPoolBUnsoldComplete && !isAuctionFinished && (
        <div className="bg-surface-card border-2 border-green-accent/60 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-green-accent/15 border border-green-accent flex items-center justify-center text-green-accent shrink-0">
              <span className="material-symbols-outlined text-2xl">flag</span>
            </div>
            <div>
              <span className="font-heading text-2xl font-bold uppercase text-white tracking-wide">
                All Lots Processed
              </span>
              <p className="font-mono text-xs text-text-muted mt-0.5">
                Pool B unsold clearance is complete. Conclude the auction session when ready.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isTransitioning}
            onClick={() => handleStageTransition('concluded')}
            className="px-6 py-3 rounded-lg bg-green-accent hover:opacity-90 disabled:opacity-50 text-surface font-heading text-lg font-bold uppercase tracking-wider transition-all flex items-center gap-2 shadow-md shrink-0"
          >
            <span>{isTransitioning ? 'Concluding...' : 'Conclude Auction'}</span>
            <span className="material-symbols-outlined text-xl">check_circle</span>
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

      {/* Top Section: Player Focus / Empty State & Highest Bid (Left) + Auctioneer Controls (Middle) + Franchise Budgets & Rosters (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 xl:gap-6 items-stretch">
        {/* LEFT: Player Focus OR Clean Empty State (Cols 1-7 on lg, 1-5 on xl) */}
        <div className="lg:col-span-7 xl:col-span-5 flex flex-col gap-6">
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

              <div className="mt-5 flex flex-col sm:flex-row items-center sm:items-stretch gap-5">
                {/* PROMINENT PLAYER IMAGE: Significantly enlarged for clear face, jersey, and visual details */}
                <div className="w-full sm:w-56 md:w-64 xl:w-48 2xl:w-60 h-72 sm:h-80 xl:h-72 2xl:h-88 rounded-xl bg-surface-dark border-2 border-lime-accent/40 overflow-hidden shrink-0 shadow-2xl relative flex items-center justify-center">
                  {currentLot.photoUrl && !imgFailed ? (
                    <img
                      alt={currentLot.name}
                      className="w-full h-full object-cover object-top"
                      src={currentLot.photoUrl}
                      onError={() => setImgFailed(true)}
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center bg-[#141A20] text-lime-accent">
                      <span className="material-symbols-outlined text-6xl opacity-30 mb-2">person</span>
                      <span className="font-heading text-5xl font-extrabold tracking-tight">
                        {currentLot.name.slice(0, 2).toUpperCase()}
                      </span>
                    </div>
                  )}
                  <span className="absolute top-2.5 left-2.5 bg-surface-dark/90 backdrop-blur border border-border-subtle font-mono text-[10px] uppercase font-bold text-lime-accent px-2 py-0.5 rounded shadow">
                    ACTIVE BLOCK
                  </span>
                </div>

                {/* PLAYER INFORMATION: Reorganized to balance with the large image */}
                <div className="flex flex-col justify-between text-center sm:text-left flex-1 py-1">
                  <div>
                    <div className="flex items-center gap-2 justify-center sm:justify-start flex-wrap">
                      <span className="font-mono text-xs uppercase tracking-wider text-lime-accent font-semibold">
                        {state.activePool === 'Unsold'
                          ? 'Final Unsold Clearance'
                          : `Candidate Athlete • ${currentLot.pool}`}
                      </span>
                      {currentLot.dept && (
                        <span className="font-mono text-xs text-text-muted px-2 py-0.5 rounded bg-surface-dark border border-border-subtle">
                          {currentLot.dept}
                        </span>
                      )}
                    </div>
                    <h1 className="font-heading text-3xl sm:text-4xl xl:text-3xl 2xl:text-4xl font-extrabold uppercase tracking-tight text-text-warm mt-2 leading-tight">
                      {currentLot.name}
                    </h1>

                    <div className="mt-4 flex flex-wrap gap-2.5 items-center justify-center sm:justify-start">
                      <span className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold flex items-center gap-1.5 ${getPositionBadgeClass(currentLot.role)}`}>
                        <span className="material-symbols-outlined text-sm">sports_soccer</span>
                        <span>{normalizePosition(currentLot.role)}</span>
                        {currentLot.roleDetail && (
                          <span className="opacity-80">({currentLot.roleDetail})</span>
                        )}
                      </span>

                      <span className="bg-surface-dark px-3 py-1.5 rounded-lg border border-border-subtle text-text-warm font-mono text-xs flex items-center gap-1.5">
                        <span className="text-text-muted">Pool:</span>
                        <strong className="text-white">{currentLot.pool}</strong>
                      </span>
                    </div>
                  </div>

                  <div className="mt-5 pt-4 border-t border-border-subtle grid grid-cols-2 gap-3 text-left">
                    <div className="bg-surface-dark p-3 rounded-lg border border-border-subtle">
                      <span className="font-mono text-[11px] text-text-muted uppercase block">Opening Base Price</span>
                      <span className="font-heading text-2xl font-bold text-lime-accent">
                        ₹{currentLot.basePrice.toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="bg-surface-dark p-3 rounded-lg border border-border-subtle">
                      <span className="font-mono text-[11px] text-text-muted uppercase block">Active Bids Logged</span>
                      <span className="font-heading text-2xl font-bold text-text-warm">
                        {state.currentLotBids.length}
                      </span>
                    </div>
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
                  ACTIVE STAGE:{' '}
                  {activeStage === 'pool_a_unsold'
                    ? 'POOL A UNSOLD ROUND'
                    : activeStage === 'pool_b_unsold'
                    ? 'POOL B UNSOLD ROUND'
                    : activeStage === 'pool_b'
                    ? 'POOL B'
                    : activeStage === 'concluded'
                    ? 'CONCLUDED'
                    : 'POOL A'}
                </span>
              </div>
              <div className="absolute top-3 right-4 font-mono text-xs text-text-muted">
                {activeStage === 'pool_a_unsold'
                  ? `${remainingPoolAUnsold} awaiting clearance`
                  : activeStage === 'pool_b_unsold'
                  ? `${remainingPoolBUnsold} awaiting clearance`
                  : activeStage === 'pool_a'
                  ? `${remainingPoolA} eligible in pool`
                  : activeStage === 'pool_b'
                  ? `${remainingPoolB} eligible in pool`
                  : '0 remaining'}
              </div>

              <div className="w-16 h-16 rounded-full bg-surface-dark border border-border-subtle flex items-center justify-center text-accent-lime mb-4 shadow-inner">
                <span className="material-symbols-outlined text-3xl">sports_soccer</span>
              </div>

              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold uppercase text-white tracking-tight">
                No Player on the Auction Block
              </h2>
              <p className="font-mono text-sm text-text-muted max-w-md mt-2 mb-6">
                {activeStage === 'pool_a_unsold'
                  ? 'Pool A unsold clearance round is active. Draw the next unsold Pool A candidate in chronological order.'
                  : activeStage === 'pool_b_unsold'
                  ? 'Pool B unsold clearance round is active. Draw the next unsold Pool B candidate in chronological order.'
                  : `Previous lot settled. Draw a random player from ${state.activePool} to commence bidding.`}
              </p>

              {/* Error feedback banner */}
              {drawError && (
                <div className="mb-4 px-4 py-3 rounded-lg bg-red-500/15 border border-red-500/40 text-red-300 font-mono text-xs flex items-center gap-2.5 max-w-md text-left">
                  <span className="material-symbols-outlined text-base text-red-400 shrink-0">error</span>
                  <span>{drawError}</span>
                </div>
              )}

              {/* DRAW NEXT PLAYER BUTTON */}
              <button
                type="button"
                onClick={handleDrawNextPlayer}
                disabled={
                  isDrawing ||
                  Boolean(currentLot) ||
                  isSessionPausedOrDone ||
                  (activeStage === 'pool_a' && remainingPoolA === 0) ||
                  (activeStage === 'pool_a_unsold' && remainingPoolAUnsold === 0) ||
                  (activeStage === 'pool_b' && remainingPoolB === 0) ||
                  (activeStage === 'pool_b_unsold' && remainingPoolBUnsold === 0) ||
                  activeStage === 'concluded'
                }
                className="px-8 py-4 bg-accent-lime hover:bg-lime-dim disabled:opacity-40 disabled:cursor-not-allowed text-surface font-heading text-2xl font-black uppercase tracking-wider rounded-xl transition-all shadow-[0_0_20px_rgba(199,243,107,0.3)] flex items-center gap-3 transform active:scale-95"
              >
                {isDrawing ? (
                  <>
                    <span className="material-symbols-outlined text-2xl animate-spin">progress_activity</span>
                    <span>Drawing Next Athlete...</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-2xl">casino</span>
                    <span>Draw Next Player</span>
                  </>
                )}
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

        {/* MIDDLE: 4. AUCTIONEER CONTROLS (Cols 8-12 on lg, 6-9 on xl) */}
        <div className="lg:col-span-5 xl:col-span-4 flex flex-col gap-4">
          <div className="bg-surface-card border border-border-subtle rounded-xl p-5 2xl:p-6 shadow-sm flex flex-col justify-between h-full">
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
                  disabled={!currentLot || !activeLot?.leadingTeamId}
                  onClick={() => setModalAction('SOLD')}
                  title={!activeLot?.leadingTeamId ? 'Record at least one valid bid before marking sold' : 'Mark lot sold'}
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

        {/* RIGHT: 5. FRANCHISE BUDGETS & ROSTERS (Full width on lg, Cols 10-12 on xl) */}
        <div className="lg:col-span-12 xl:col-span-3 flex flex-col">
          <div className="bg-surface-card border border-border-subtle rounded-xl p-4 sm:p-5 shadow-sm flex flex-col h-full">
            <div className="flex items-center justify-between pb-3 border-b border-border-subtle mb-3">
              <h3 className="font-heading text-xl font-bold uppercase tracking-wider text-text-warm flex items-center gap-2">
                <span className="material-symbols-outlined text-lime-accent text-lg">
                  account_balance_wallet
                </span>
                Franchise Budgets &amp; Rosters
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 xl:grid-cols-1 gap-2.5 flex-1">
              {state.teams.map((team) => {
                const isLeading = state.leadingTeam === team.name;
                return (
                  <div
                    key={team.id}
                    className={`bg-surface-dark rounded-lg p-3 relative hover-card-elevate transition-all duration-150 flex flex-col justify-between ${
                      isLeading
                        ? 'border-2 border-lime-accent/80 shadow-[0_0_12px_rgba(199,243,107,0.12)]'
                        : 'border border-border-subtle hover:border-text-muted/60'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-0.5">
                        <span
                          className={`font-heading text-base xl:text-lg font-bold uppercase truncate ${
                            isLeading ? 'text-lime-accent' : 'text-text-warm'
                          }`}
                          title={team.name}
                        >
                          {team.name}
                        </span>
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-surface-card border border-border-subtle font-bold text-text-warm shrink-0 whitespace-nowrap">
                          {team.squadCount} Players
                        </span>
                      </div>
                      <div className="text-xs font-mono text-text-muted mb-2 flex items-center gap-1 truncate">
                        <span className="text-lime-accent font-semibold">Captain:</span>{' '}
                        <span className="truncate">{team.captainName}</span>
                      </div>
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
        </div>
      </div>

      {/* PHASE 3: RECENTLY AUCTIONED PLAYERS SECTION (LATEST 5 FINALIZED BOUTS) */}
      <div className="bg-surface-card border border-border-subtle rounded-xl p-5 shadow-sm">
        <div className="flex items-center justify-between pb-3 border-b border-border-subtle mb-4">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-lime-accent text-xl">history</span>
            <h3 className="font-heading text-xl font-bold uppercase tracking-wider text-text-warm">
              Recently Auctioned Players
            </h3>
            <span className="font-mono text-xs px-2 py-0.5 rounded bg-surface-dark border border-border-subtle text-text-muted">
              {recentlyAuctioned.length} of 5 Finalized
            </span>
          </div>
          <span className="font-mono text-xs text-text-muted hidden sm:inline">
            Chronological Auction Records (Newest First)
          </span>
        </div>

        {recentlyAuctioned.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {recentlyAuctioned.map((item) => {
              const isSold = item.outcome === 'sold';
              const normRole = normalizePosition(item.role);
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setInspectedHistoryItem(item)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setInspectedHistoryItem(item);
                    }
                  }}
                  className={`bg-surface-dark rounded-lg p-3.5 border transition-all duration-150 flex flex-col justify-between hover-card-elevate cursor-pointer focus:outline-none focus:ring-2 focus:ring-lime-accent/60 ${
                    isSold
                      ? 'border-border-subtle hover:border-lime-accent/50'
                      : 'border-amber-accent/30 bg-amber-accent/5 hover:border-amber-accent/60'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-mono text-xs text-text-muted font-bold">
                        LOT #{String(item.lotNumber).padStart(2, '0')}
                      </span>
                      {isSold ? (
                        <span className="font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-green-accent/15 text-green-accent border border-green-accent/30">
                          SOLD
                        </span>
                      ) : (
                        <span className="font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-amber-accent/15 text-amber-accent border border-amber-accent/30">
                          UNSOLD
                        </span>
                      )}
                    </div>

                    <h4 className="font-heading text-lg font-bold uppercase text-text-warm leading-snug truncate">
                      {item.playerName}
                    </h4>

                    <div className="mt-1.5 flex items-center gap-2">
                      <span
                        className={`font-mono text-[11px] px-2 py-0.5 rounded font-semibold ${getPositionBadgeClass(
                          normRole
                        )}`}
                      >
                        {normRole}
                      </span>
                      <span className="font-mono text-[11px] text-text-muted">
                        {item.pool}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-border-subtle/80 flex flex-col gap-1">
                    {isSold ? (
                      <>
                        <div className="flex items-center justify-between text-xs font-mono">
                          <span className="text-text-muted">Team:</span>
                          <span className="font-heading text-sm font-bold uppercase text-text-warm truncate max-w-[120px]">
                            {item.winningTeam}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs font-mono">
                          <span className="text-text-muted">Final Price:</span>
                          <span className="font-mono text-sm font-bold text-lime-accent">
                            ₹{item.finalPrice?.toLocaleString('en-IN')}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-between text-xs font-mono py-1">
                        <span className="text-amber-accent font-semibold flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-accent"></span>
                          Queued for Clearance
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-8 px-4 text-center border border-dashed border-border-subtle rounded-lg bg-surface-dark/50">
            <span className="material-symbols-outlined text-3xl text-text-muted/60 mb-1">
              sports_soccer
            </span>
            <p className="font-mono text-sm text-text-muted">
              No finalized auction records yet. Concluded lots will appear here automatically.
            </p>
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      <Modal
        isOpen={Boolean(modalAction && currentLot)}
        onClose={() => setModalAction(null)}
        maxWidthClass="max-w-md"
        ariaLabel="Confirm Lot Settlement"
        disableClose={isSettling}
      >
        {currentLot && (
          <div className="p-6 flex flex-col gap-4">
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
                    activeLot?.leadingTeamName
                  } for ₹${(activeLot?.currentBid ?? 0).toLocaleString('en-IN')}?`
                : `Mark Lot #${currentLot.lotNumber} (${currentLot.name}) as UNSOLD? The player will enter the unsold queue.`}
            </p>
            <div className="flex items-center justify-end gap-3 mt-2">
              <button
                type="button"
                disabled={isSettling}
                onClick={() => setModalAction(null)}
                className="px-4 py-2 rounded bg-surface-dark border border-border-subtle font-mono text-sm text-text-warm hover:bg-[#20272e] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSettling}
                onClick={handleConfirmAction}
                className={`px-5 py-2 rounded font-heading text-lg font-bold uppercase tracking-wide text-surface transition-all duration-150 active:scale-95 shadow-md disabled:opacity-50 flex items-center gap-2 ${
                  modalAction === 'SOLD'
                    ? 'bg-green-accent hover:opacity-90 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                    : 'bg-amber-accent hover:opacity-90 shadow-[0_0_12px_rgba(245,158,11,0.25)]'
                }`}
              >
                {isSettling && (
                  <span className="material-symbols-outlined text-lg animate-spin">
                    progress_activity
                  </span>
                )}
                <span>
                  {isSettling
                    ? 'Settling...'
                    : modalAction === 'SOLD'
                    ? 'Mark Sold'
                    : 'Mark Unsold'}
                </span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Stop Auction Confirmation Modal */}
      <Modal
        isOpen={showStopSessionModal}
        onClose={() => setShowStopSessionModal(false)}
        maxWidthClass="max-w-md"
        ariaLabel="Stop Current Auction Session"
        disableClose={isStoppingSession}
      >
        <div className="p-6 flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-3xl text-red-400">stop_circle</span>
            <h3 className="font-heading text-2xl font-bold uppercase text-text-warm">
              Stop Current Auction?
            </h3>
          </div>
          <p className="font-mono text-sm text-text-muted leading-relaxed">
            This will immediately stop and conclude <strong className="text-white">{activeSession.title}</strong>. Any unsettled active lot on the block will be cancelled, while all completed sales, unsold records, squads, and purse ledgers will be preserved.
          </p>
          <div className="flex items-center justify-end gap-3 mt-2">
            <button
              type="button"
              disabled={isStoppingSession}
              onClick={() => setShowStopSessionModal(false)}
              className="px-4 py-2 rounded bg-surface-dark border border-border-subtle font-mono text-sm text-text-warm hover:bg-[#20272e] transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isStoppingSession}
              onClick={handleStopSession}
              className="px-5 py-2 rounded bg-red-600 hover:bg-red-500 font-heading text-lg font-bold uppercase tracking-wide text-white transition-all duration-150 active:scale-95 shadow-md disabled:opacity-50 flex items-center gap-2"
            >
              {isStoppingSession && (
                <span className="material-symbols-outlined text-lg animate-spin">progress_activity</span>
              )}
              <span>{isStoppingSession ? 'Stopping...' : 'Stop Auction'}</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* Player Dossier Modal for Recently Auctioned Cards */}
      <PlayerDossierModal
        player={
          inspectedHistoryItem
            ? {
                id: inspectedHistoryItem.playerId || inspectedHistoryItem.id,
                lotNumber: inspectedHistoryItem.lotNumber,
                name: inspectedHistoryItem.playerName,
                role: inspectedHistoryItem.role,
                pool: inspectedHistoryItem.pool,
                photoUrl: inspectedHistoryItem.photoUrl,
                basePrice: inspectedHistoryItem.basePrice || 0,
                soldPrice: inspectedHistoryItem.finalPrice,
                winningTeam: inspectedHistoryItem.winningTeam,
                outcome: inspectedHistoryItem.outcome,
                bidHistory: inspectedHistoryItem.bids,
              }
            : null
        }
        onClose={() => setInspectedHistoryItem(null)}
      />
    </main>
  );
};
