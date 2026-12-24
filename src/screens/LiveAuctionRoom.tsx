import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuction } from '../context/AuctionContext';
import { useToast } from '../context/ToastContext';
import { normalizePosition, getPositionBadgeClass } from '../utils/positionUtils';
import { resolvePlayerPhotoUrl } from '../lib/storageService';
import { Modal } from '../components/Modal';
import { PlayerDossierModal } from '../components/PlayerDossierModal';
import { TeamLogo } from '../components/TeamLogo';
import { AuctionHistoryItem } from '../types';
import { getTeamCardLayout } from '../utils/teamCardLayout';
import {
  calculateReserveBreakdown,
  computeTeamSquadCounts,
  evaluateBidEligibility,
} from '../utils/purseProtection';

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
    undoLastBid,
    squadComposition,
    transitionStage,
    stopSession,
    poolAUnsoldQueue,
    poolBUnsoldQueue,
  } = useAuction();

  const { showSuccess, showError } = useToast();
  const [isDrawing, setIsDrawing] = useState<boolean>(false);
  const [isSettling, setIsSettling] = useState<boolean>(false);
  const [isSubmittingBid, setIsSubmittingBid] = useState<boolean>(false);
  const [isUndoingBid, setIsUndoingBid] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [isStoppingSession, setIsStoppingSession] = useState<boolean>(false);
  const [showStopSessionModal, setShowStopSessionModal] = useState<boolean>(false);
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
        dept: activeLot.player.dept || 'OSL Player',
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
  const recentlyAuctioned = useMemo(
    () =>
      [...state.history]
        .sort((a, b) => (b.finalizedAt || 0) - (a.finalizedAt || 0))
        .slice(0, 5),
    [state.history]
  );

  // Pre-compute per-team squad counts once per squadPlayers/teams change instead of per card per render
  const squadCountsByTeamId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeTeamSquadCounts>>();
    for (const team of state.teams) {
      map.set(team.id, computeTeamSquadCounts(team.id, state.squadPlayers));
    }
    return map;
  }, [state.teams, state.squadPlayers]);

  const teamCardLayout = useMemo(() => getTeamCardLayout(state.teams), [state.teams]);

  // Local state for bid input and modal
  const [bidInputValue, setBidInputValue] = useState<string>('10,500');
  const [modalAction, setModalAction] = useState<'SOLD' | 'UNSOLD' | null>(null);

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

  // Authoritative database bid recording handler (used by both quick +500/+1000 and manual input)
  const submitTeamBid = async (teamId: string, teamName: string, amount: number) => {
    if (!currentLot || !activeLot || isSubmittingBid || isUndoingBid || isSettling) return;
    setActionError(null);

    if (!Number.isFinite(amount) || amount <= 0) {
      setActionError('Please enter a valid positive bid amount.');
      return;
    }

    if (!activeLot.leadingTeamId && amount < activeLot.basePrice) {
      setActionError(
        `Opening bid must be at least the base price (₹${activeLot.basePrice.toLocaleString('en-IN')}).`
      );
      return;
    }

    if (activeLot.leadingTeamId && amount < state.currentBid + 1) {
      setActionError(
        `Bid amount must be at least ₹${(state.currentBid + 1).toLocaleString('en-IN')} (strictly greater than current bid ₹${state.currentBid.toLocaleString('en-IN')}).`
      );
      return;
    }

    const teamObj = state.teams.find((t) => t.id === teamId);
    if (!teamObj) {
      setActionError(`Could not find matching franchise for "${teamName}".`);
      return;
    }

    const counts = computeTeamSquadCounts(teamObj.id, state.squadPlayers);
    const eligibility = evaluateBidEligibility({
      remainingPurse: teamObj.remainingPurse,
      proposedBid: amount,
      playerPool: currentLot.pool,
      config: squadComposition,
      counts,
      poolBBasePrice: state.poolBBasePrice,
      poolABasePrice: state.poolABasePrice,
      sessionStage: activeSession?.active_stage || 'pool_a',
    });

    if (!eligibility.isEligible) {
      setActionError(eligibility.reason || `${teamObj.name} is not financially eligible for this bid.`);
      return;
    }

    setIsSubmittingBid(true);
    try {
      dispatch({ type: 'SELECT_BIDDING_TEAM', payload: teamObj.name });
      await recordBid(activeLot.id, teamObj.id, amount);
      showFeedback(`Bid recorded: ₹${amount.toLocaleString('en-IN')} by ${teamObj.name}`);
    } catch (err: any) {
      console.error('Failed to record bid to database:', err);
      setActionError(err.message || 'Failed to record bid to database.');
    } finally {
      setIsSubmittingBid(false);
    }
  };

  const handleManualBidSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!currentLot || !activeLot) return;
    const numeric = parseInt(bidInputValue.replace(/,/g, ''), 10);
    if (isNaN(numeric) || numeric <= 0) {
      setActionError('Please enter a valid positive bid amount.');
      return;
    }

    const targetTeam = state.teams.find(
      (t) => t.name === state.selectedBiddingTeam || t.id === state.selectedBiddingTeam
    );
    if (!targetTeam) {
      setActionError(`Could not find matching franchise for "${state.selectedBiddingTeam}".`);
      return;
    }

    await submitTeamBid(targetTeam.id, targetTeam.name, numeric);
  };

  const handleUndoLastBid = async () => {
    if (!currentLot || !activeLot || state.currentLotBids.length === 0 || isUndoingBid || isSubmittingBid || isSettling) {
      return;
    }
    setActionError(null);
    setIsUndoingBid(true);
    try {
      const res = await undoLastBid(activeLot.id);
      const undoneAmt = Number(res?.result?.undone_amount ?? 0);
      showFeedback(
        undoneAmt > 0
          ? `Reversed last bid (₹${undoneAmt.toLocaleString('en-IN')}).`
          : 'Last bid reversed.'
      );
    } catch (err: any) {
      console.error('Failed to undo last bid:', err);
      setActionError(err.message || 'Failed to undo last bid.');
    } finally {
      setIsUndoingBid(false);
    }
  };

  const setActionError = (msg: string | null) => {
    if (msg) showError(msg);
  };
  const setDrawError = (msg: string | null) => {
    if (msg) showError(msg);
  };
  const showFeedback = (msg: string) => {
    showSuccess(msg);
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

  if (isAuctionFinished) {
    return (
      <main className="relative flex-1 min-h-[calc(100vh-4rem)] w-full pt-16 overflow-hidden flex items-center justify-center bg-[#101418]">
        {/* Subtle football pitch geometry watermark */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
          <svg
            className="w-full h-full max-w-[1400px] opacity-[0.07]"
            viewBox="0 0 1200 700"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <rect x="60" y="40" width="1080" height="620" stroke="#C7F36B" strokeWidth="2" />
            <line x1="600" y1="40" x2="600" y2="660" stroke="#C7F36B" strokeWidth="2" />
            <circle cx="600" cy="350" r="110" stroke="#C7F36B" strokeWidth="2" />
            <circle cx="600" cy="350" r="6" fill="#C7F36B" />
            <rect x="60" y="190" width="170" height="320" stroke="#C7F36B" strokeWidth="2" />
            <rect x="970" y="190" width="170" height="320" stroke="#C7F36B" strokeWidth="2" />
            <rect x="60" y="260" width="60" height="180" stroke="#C7F36B" strokeWidth="2" />
            <rect x="1080" y="260" width="60" height="180" stroke="#C7F36B" strokeWidth="2" />
          </svg>
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(199,243,107,0.14)_0%,rgba(16,20,24,0.65)_48%,rgba(16,20,24,0.98)_80%)]" />
        </div>

        {/* Full-screen centered completion hero */}
        <section
          aria-live="polite"
          className="relative z-10 w-full max-w-3xl mx-auto px-6 py-16 flex flex-col items-center text-center"
        >
          {/* Official club crest with subtle neon ring */}
          <div className="relative mb-8">
            <div className="absolute -inset-4 rounded-full bg-[#C7F36B]/15 blur-2xl animate-pulse" />
            <div className="relative w-28 h-28 sm:w-32 sm:h-32 rounded-full ring-2 ring-[#C7F36B]/60 shadow-[0_0_40px_rgba(199,243,107,0.28)] overflow-hidden">
              <img
                src="/fc-rgukt-ongole-logo.png"
                alt="Football Club RGUKT Ongole Logo"
                className="w-full h-full rounded-full object-cover"
              />
            </div>
            <div className="absolute -bottom-2 -right-2 w-10 h-10 rounded-full bg-[#C7F36B] text-[#101418] border-4 border-[#101418] flex items-center justify-center shadow-[0_0_20px_rgba(199,243,107,0.5)]">
              <span className="material-symbols-outlined text-xl font-black">emoji_events</span>
            </div>
          </div>

          <span className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#C7F36B]/10 border border-[#C7F36B]/35 text-[#C7F36B] font-mono text-xs font-bold uppercase tracking-[0.2em] mb-5">
            <span className="w-2 h-2 rounded-full bg-[#C7F36B]" />
            <span>{activeSession.season_label || '2025-26 SEASON'} • FINAL WHISTLE</span>
          </span>

          <h1 className="font-headline text-5xl sm:text-6xl md:text-7xl font-black uppercase tracking-tight text-white leading-[0.95] drop-shadow-[0_0_24px_rgba(199,243,107,0.18)]">
            AUCTION COMPLETED
          </h1>

          <p className="mt-5 max-w-xl font-sans text-base sm:text-lg text-on-surface-muted leading-relaxed">
            {activeSession.title
              ? `${activeSession.title} has officially concluded. All team rosters, acquisitions, and final purse balances are now locked in.`
              : 'All pools and bidding rounds have officially concluded. Every team roster and final squad balance is ready to review.'}
          </p>

          <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-4">
            <Link
              to="/teams"
              className="group inline-flex items-center justify-center gap-3 px-9 py-4 rounded-xl bg-[#C7F36B] hover:bg-[#d4f784] text-[#101418] font-headline text-xl font-black uppercase tracking-wider shadow-[0_0_28px_rgba(199,243,107,0.35)] hover:shadow-[0_0_40px_rgba(199,243,107,0.5)] transition-all duration-200 hover:-translate-y-0.5"
            >
              <span className="material-symbols-outlined text-2xl">groups</span>
              <span>View Teams</span>
              <span className="material-symbols-outlined text-2xl transition-transform duration-200 group-hover:translate-x-1">
                arrow_forward
              </span>
            </Link>
          </div>
        </section>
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

      {/* Top Section: Player Focus / Empty State & Highest Bid (Left) + Auctioneer Controls (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 xl:gap-6 items-stretch">
        {/* LEFT: Player Focus OR Clean Empty State */}
        <div className="lg:col-span-7 xl:col-span-6 flex flex-col gap-6">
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
                          : `Candidate Player • ${currentLot.pool}`}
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
                        <span>
                          {normalizePosition(currentLot.role) === 'Goalkeeper'
                            ? 'Goal Keeper'
                            : normalizePosition(currentLot.role)}
                        </span>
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
                  (activeStage === 'pool_b_unsold' && remainingPoolBUnsold === 0)
                }
                className="px-8 py-4 bg-accent-lime hover:bg-lime-dim disabled:opacity-40 disabled:cursor-not-allowed text-surface font-heading text-2xl font-black uppercase tracking-wider rounded-xl transition-all shadow-[0_0_20px_rgba(199,243,107,0.3)] flex items-center gap-3 transform active:scale-95"
              >
                {isDrawing ? (
                  <>
                    <span className="material-symbols-outlined text-2xl animate-spin">progress_activity</span>
                    <span>Drawing Next Player...</span>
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

          {/* 3. UNIFIED CURRENT HIGHEST BID & LEADING TEAM CARD */}
          {(() => {
            const hasLeadingBid = Boolean(currentLot && state.leadingTeam);
            const highestBiddingTeam =
              currentLot && (activeLot?.leadingTeamId || state.leadingTeam)
                ? state.teams.find(
                    (t) =>
                      (activeLot?.leadingTeamId && t.id === activeLot.leadingTeamId) ||
                      (state.leadingTeam && t.name === state.leadingTeam)
                  )
                : undefined;

            return (
              <div className="bg-surface-card border border-border-subtle rounded-xl p-5 sm:p-6 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5 sm:gap-6">
                  {/* Left Section: Leading Bidding Team & Circular Logo */}
                  <div className="flex items-center gap-4 sm:max-w-[56%] min-w-0">
                    {hasLeadingBid ? (
                      <>
                        <TeamLogo
                          logoUrl={highestBiddingTeam?.logoUrl}
                          teamName={highestBiddingTeam?.name || state.leadingTeam!}
                          shortCode={highestBiddingTeam?.shortCode}
                          sizeClass="w-20 h-20 sm:w-24 sm:h-24"
                          roundedClass="rounded-full"
                          textClass="text-xl"
                          className="border border-lime-accent/30 bg-surface-dark/80 shadow-md"
                        />
                        <div className="flex flex-col gap-1 min-w-0">
                          <span className="font-mono text-[11px] uppercase tracking-wider text-text-muted font-semibold flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-lime-accent text-sm shrink-0">
                              flag
                            </span>
                            <span>Leading Team</span>
                          </span>
                          <span className="font-heading text-2xl sm:text-3xl font-extrabold uppercase text-text-warm tracking-wide leading-tight break-words">
                            {state.leadingTeam}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-surface-dark border border-border-subtle flex items-center justify-center text-text-muted shrink-0">
                          <span className="material-symbols-outlined text-3xl opacity-60">flag</span>
                        </div>
                        <div className="flex flex-col gap-1 min-w-0">
                          <span className="font-mono text-[11px] uppercase tracking-wider text-text-muted font-semibold">
                            Leading Team
                          </span>
                          <span className="font-heading text-xl sm:text-2xl font-bold uppercase text-text-muted tracking-wide leading-tight">
                            Awaiting Opening Bid
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Right Section: Current Highest Bid Amount */}
                  <div className="pt-4 border-t border-border-subtle sm:pt-0 sm:border-t-0 sm:border-l sm:pl-6 flex flex-col sm:items-end gap-2 min-w-0 shrink-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          currentLot ? 'bg-lime-accent animate-pulse' : 'bg-surface-border'
                        }`}
                      ></span>
                      <span className="font-mono text-xs uppercase tracking-wider text-text-muted font-semibold">
                        Current Highest Bid
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2">
                      <span className="font-heading text-3xl sm:text-4xl text-text-muted font-bold">₹</span>
                      <span className="font-heading text-5xl sm:text-6xl xl:text-7xl font-extrabold text-lime-accent tracking-tight leading-none">
                        {currentLot ? state.currentBid.toLocaleString('en-IN') : '0'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>

        {/* RIGHT: 4. AUCTIONEER CONTROLS */}
        <div className="lg:col-span-5 xl:col-span-6 flex flex-col gap-4">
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

              {/* 4a. Compact Rectangular Team Cards with Exact Centered Arrangements */}
              <div className="mt-4">
                <div className="flex items-center justify-between mb-2">
                  <label className="block font-mono text-xs uppercase font-semibold text-text-muted">
                    Select Bidding Team &amp; Quick Bid ({state.teams.length}):
                  </label>
                </div>
                {(() => {
                  const layout = teamCardLayout;
                  const gapPx = 10; // matches gap-2.5
                  return (
                    <div className="flex flex-col gap-2.5">
                      {layout.rows.map((row) => {
                        const cardWidthStyle = `calc((100% - ${(row.columnsPerRow - 1) * gapPx}px) / ${row.columnsPerRow})`;
                        return (
                          <div
                            key={row.rowIndex}
                            className="flex flex-wrap sm:flex-nowrap justify-center gap-2.5 w-full"
                          >
                            {row.items.map((team) => {
                              const isSelected = state.selectedBiddingTeam === team.name;
                              const isLeading = state.leadingTeam === team.name;
                              const counts =
                                squadCountsByTeamId.get(team.id) ||
                                computeTeamSquadCounts(team.id, state.squadPlayers);
                              const breakdown = calculateReserveBreakdown({
                                config: squadComposition,
                                counts,
                                poolABasePrice: state.poolABasePrice,
                                poolBBasePrice: state.poolBBasePrice,
                                activeLotPool: currentLot?.pool ?? null,
                                sessionStage: activeStage,
                              });
                              const currentReserve = breakdown.totalReserve;
                              const reserveTooltip = [
                                `Total Reserve: ₹${breakdown.totalReserve.toLocaleString('en-IN')}`,
                                breakdown.poolAReserveReleased
                                  ? 'Pool A Reserve: ₹0 (Released — Pool A complete)'
                                  : squadComposition.minPoolAPlayers !== null
                                  ? `Pool A (${breakdown.reservedPoolASlots} other slot${breakdown.reservedPoolASlots === 1 ? '' : 's'} × ₹${state.poolABasePrice.toLocaleString('en-IN')}): ₹${breakdown.poolAReserve.toLocaleString('en-IN')}`
                                  : 'Pool A Reserve: disabled',
                                breakdown.poolBReserveReleased
                                  ? 'Pool B Reserve: ₹0 (Released — Pool B complete)'
                                  : `Pool B (${breakdown.reservedPoolBSlots} other slot${breakdown.reservedPoolBSlots === 1 ? '' : 's'} × ₹${state.poolBBasePrice.toLocaleString('en-IN')}): ₹${breakdown.poolBReserve.toLocaleString('en-IN')}`,
                              ].join(' | ');

                              const bid500Amount = currentLot ? state.currentBid + 500 : 0;
                              const bid1000Amount = currentLot ? state.currentBid + 1000 : 0;

                              const elig500 = currentLot
                                ? evaluateBidEligibility({
                                    remainingPurse: team.remainingPurse,
                                    proposedBid: bid500Amount,
                                    playerPool: currentLot.pool,
                                    config: squadComposition,
                                    counts,
                                    poolBBasePrice: state.poolBBasePrice,
                                    poolABasePrice: state.poolABasePrice,
                                    sessionStage: activeStage,
                                  })
                                : null;

                              const elig1000 = currentLot
                                ? evaluateBidEligibility({
                                    remainingPurse: team.remainingPurse,
                                    proposedBid: bid1000Amount,
                                    playerPool: currentLot.pool,
                                    config: squadComposition,
                                    counts,
                                    poolBBasePrice: state.poolBBasePrice,
                                    poolABasePrice: state.poolABasePrice,
                                    sessionStage: activeStage,
                                  })
                                : null;

                              const disable500 =
                                !currentLot ||
                                isSubmittingBid ||
                                isUndoingBid ||
                                isSessionPausedOrDone ||
                                !elig500?.isEligible;

                              const disable1000 =
                                !currentLot ||
                                isSubmittingBid ||
                                isUndoingBid ||
                                isSessionPausedOrDone ||
                                !elig1000?.isEligible;

                              const isIneligible = Boolean(currentLot && elig500 && !elig500.isEligible);
                              const ineligibilityExplanation = isIneligible
                                ? elig500?.reason
                                : currentLot && elig1000 && !elig1000.isEligible
                                ? `+₹1,000 blocked: ${elig1000.reason}`
                                : null;

                              return (
                                <div
                                  key={team.id}
                                  role="button"
                                  tabIndex={0}
                                  style={{ '--team-card-w': cardWidthStyle } as React.CSSProperties}
                                  onClick={() =>
                                    dispatch({ type: 'SELECT_BIDDING_TEAM', payload: team.name })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      dispatch({ type: 'SELECT_BIDDING_TEAM', payload: team.name });
                                    }
                                  }}
                                  className={`team-opt w-full sm:w-[var(--team-card-w)] shrink-0 text-left p-2 rounded-lg bg-surface-dark flex flex-col justify-between gap-1.5 transition-all cursor-pointer select-none ${
                                    isSelected && isLeading
                                      ? 'border-2 border-lime-accent ring-1 ring-lime-accent/50 shadow-[0_0_12px_rgba(199,243,107,0.22)]'
                                      : isSelected
                                      ? 'border-2 border-lime-accent shadow-[0_0_10px_rgba(199,243,107,0.12)]'
                                      : isLeading
                                      ? 'border-2 border-amber-accent/80 shadow-[0_0_10px_rgba(245,158,11,0.15)]'
                                      : 'border border-border-subtle hover:border-lime-accent/50'
                                  } ${isIneligible ? 'opacity-75' : ''}`}
                                >
                                  {/* Status badges row */}
                                  <div className="flex items-center justify-between gap-1 min-h-[16px]">
                                    <div className="flex items-center gap-1 flex-wrap">
                                      {isSelected && (
                                        <span className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-lime-accent text-surface leading-none">
                                          Selected
                                        </span>
                                      )}
                                      {isLeading && (
                                        <span className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-amber-accent/20 text-amber-accent border border-amber-accent/50 leading-none">
                                          Leading
                                        </span>
                                      )}
                                      {!isSelected && !isLeading && (
                                        <span className="text-[9px] font-mono uppercase text-text-muted/60 leading-none">
                                          {team.shortCode}
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[10px] font-mono text-text-muted shrink-0">
                                      SQ <strong className="text-text-warm">{team.squadCount}</strong>
                                    </span>
                                  </div>

                                  {/* Prominent Centered Circular Team Logo + Compact Name & Captain */}
                                  <div className="flex flex-col items-center text-center gap-1.5">
                                    <TeamLogo
                                      logoUrl={team.logoUrl}
                                      teamName={team.name}
                                      shortCode={team.shortCode}
                                      sizeClass="w-24 h-24 sm:w-[104px] sm:h-[104px]"
                                      roundedClass="rounded-full"
                                      paddingClass="p-0"
                                      imageFit="cover"
                                      textClass="text-2xl"
                                      className="mx-auto border-border-subtle/90 bg-[#0d1116] shadow-inner"
                                    />
                                    <div className="w-full min-w-0">
                                      <div
                                        title={team.name}
                                        className={`font-heading text-sm font-bold uppercase leading-tight truncate ${
                                          isSelected ? 'text-lime-accent' : 'text-text-warm'
                                        }`}
                                      >
                                        {team.name}
                                      </div>
                                      <div
                                        title={`${team.captainName} (C)`}
                                        className="font-mono text-[10px] text-text-muted truncate"
                                      >
                                        C: {team.captainName}
                                      </div>
                                      {(squadComposition.minPoolAPlayers !== null || squadComposition.minPoolBPlayers > 0) && (
                                        <div className="font-mono text-[9px] text-text-muted/85 flex items-center justify-center gap-2 mt-0.5">
                                          {squadComposition.minPoolAPlayers !== null && (
                                            <span className={breakdown.poolAAllocationComplete ? 'text-amber-accent font-bold' : ''}>
                                              A:{counts.poolACount}/{squadComposition.minPoolAPlayers}
                                            </span>
                                          )}
                                          {squadComposition.minPoolBPlayers > 0 && (
                                            <span>
                                              B:{counts.poolBCount}/{squadComposition.minPoolBPlayers}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>

                                  {/* Purse & Pool-wise Reserve Breakdown */}
                                  <div
                                    title={reserveTooltip}
                                    className="pt-1 border-t border-border-subtle/60 flex flex-col gap-0.5 font-mono text-[10px]"
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <div className="min-w-0">
                                        <span className="text-text-muted block leading-none text-[9px] uppercase">Purse</span>
                                        <strong className="text-lime-accent text-[11px] leading-tight block truncate">
                                          ₹{team.remainingPurse.toLocaleString('en-IN')}
                                        </strong>
                                      </div>
                                      <div className="text-right min-w-0">
                                        <span className="text-text-muted block leading-none text-[9px] uppercase">Reserve</span>
                                        <strong
                                          className={`text-[11px] leading-tight block truncate ${
                                            currentReserve > 0 ? 'text-amber-accent' : 'text-text-muted'
                                          }`}
                                        >
                                          ₹{currentReserve.toLocaleString('en-IN')}
                                        </strong>
                                      </div>
                                    </div>
                                    {(squadComposition.minPoolAPlayers !== null || squadComposition.minPoolBPlayers > 0) && (
                                      <div className="flex items-center justify-between gap-1 text-[9px] text-text-muted/85 leading-none">
                                        <span>A: ₹{breakdown.poolAReserve.toLocaleString('en-IN')}</span>
                                        <span>B: ₹{breakdown.poolBReserve.toLocaleString('en-IN')}</span>
                                      </div>
                                    )}
                                  </div>

                                  {/* Quick-bid buttons inside card */}
                                  <div
                                    className="grid grid-cols-2 gap-1.5"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      disabled={disable500}
                                      title={
                                        elig500 && !elig500.isEligible
                                          ? elig500.reason || 'Financially ineligible'
                                          : `Place ₹${bid500Amount.toLocaleString('en-IN')} bid for ${team.name}`
                                      }
                                      onClick={() => submitTeamBid(team.id, team.name, bid500Amount)}
                                      className="py-1.5 px-1 rounded bg-lime-accent hover:bg-lime-dim disabled:bg-surface-card disabled:text-text-muted disabled:opacity-40 disabled:cursor-not-allowed text-surface font-mono text-[11px] font-bold transition-colors border border-transparent disabled:border-border-subtle whitespace-nowrap"
                                    >
                                      +₹500
                                    </button>
                                    <button
                                      type="button"
                                      disabled={disable1000}
                                      title={
                                        elig1000 && !elig1000.isEligible
                                          ? elig1000.reason || 'Financially ineligible'
                                          : `Place ₹${bid1000Amount.toLocaleString('en-IN')} bid for ${team.name}`
                                      }
                                      onClick={() => submitTeamBid(team.id, team.name, bid1000Amount)}
                                      className="py-1.5 px-1 rounded bg-lime-accent/90 hover:bg-lime-dim disabled:bg-surface-card disabled:text-text-muted disabled:opacity-40 disabled:cursor-not-allowed text-surface font-mono text-[11px] font-bold transition-colors border border-transparent disabled:border-border-subtle whitespace-nowrap"
                                    >
                                      +₹1,000
                                    </button>
                                  </div>

                                  {ineligibilityExplanation && (
                                    <div
                                      title={ineligibilityExplanation}
                                      className="text-[9px] font-mono text-amber-accent flex items-center gap-1 pt-1 border-t border-border-subtle/50 leading-tight"
                                    >
                                      <span className="material-symbols-outlined text-[12px] shrink-0">
                                        shield
                                      </span>
                                      <span className="truncate">{ineligibilityExplanation}</span>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>

              {/* 4b. Manual Bid Amount Input */}
              {(() => {
                const selectedTeam = state.teams.find(
                  (t) => t.name === state.selectedBiddingTeam || t.id === state.selectedBiddingTeam
                );
                const parsedManual = parseInt(bidInputValue.replace(/,/g, ''), 10);
                const manualEligibility =
                  currentLot && selectedTeam && !isNaN(parsedManual) && parsedManual > 0
                    ? evaluateBidEligibility({
                        remainingPurse: selectedTeam.remainingPurse,
                        proposedBid: parsedManual,
                        playerPool: currentLot.pool,
                        config: squadComposition,
                        counts: computeTeamSquadCounts(selectedTeam.id, state.squadPlayers),
                        poolBBasePrice: state.poolBBasePrice,
                        poolABasePrice: state.poolABasePrice,
                        sessionStage: activeStage,
                      })
                    : null;
                const manualDisabled =
                  !currentLot ||
                  isSubmittingBid ||
                  isUndoingBid ||
                  isSessionPausedOrDone ||
                  !selectedTeam ||
                  isNaN(parsedManual) ||
                  parsedManual <= 0 ||
                  (manualEligibility ? !manualEligibility.isEligible : false);

                return (
                  <form onSubmit={handleManualBidSubmit} className="mt-4">
                    <label
                      htmlFor="manual-bid-input"
                      className="block font-mono text-xs uppercase font-semibold text-text-muted mb-2"
                    >
                      Manual Bid Amount (₹){selectedTeam ? ` — ${selectedTeam.name}` : ''}:
                    </label>
                    <div className="flex items-stretch gap-2">
                      <div className="relative flex-1">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-lg text-text-muted">
                          ₹
                        </span>
                        <input
                          id="manual-bid-input"
                          disabled={!currentLot || isSubmittingBid || isSessionPausedOrDone}
                          className="w-full bg-surface-input border border-border-subtle rounded-lg py-2.5 pl-8 pr-4 font-mono text-xl font-bold text-text-warm focus:outline-none focus:border-lime-accent disabled:opacity-40"
                          value={bidInputValue}
                          onChange={(e) => setBidInputValue(e.target.value)}
                          type="text"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={manualDisabled}
                        className="px-4 py-2.5 bg-surface-dark hover:bg-[#20272e] disabled:opacity-40 disabled:cursor-not-allowed border border-lime-accent/50 text-lime-accent font-heading text-lg font-bold uppercase tracking-wider rounded-lg transition-colors shrink-0"
                      >
                        Place Bid
                      </button>
                    </div>
                    {manualEligibility && !manualEligibility.isEligible && (
                      <p className="mt-1.5 text-[11px] font-mono text-amber-accent flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[14px] shrink-0">
                          warning
                        </span>
                        <span>{manualEligibility.reason}</span>
                      </p>
                    )}
                  </form>
                );
              })()}
            </div>

            {/* 4c. Undo Last Bid & Hammer Terminal Action Buttons */}
            <div className="pt-5 mt-5 border-t border-border-subtle flex flex-col gap-3">
              <button
                type="button"
                disabled={
                  !currentLot ||
                  !activeLot ||
                  state.currentLotBids.length === 0 ||
                  isUndoingBid ||
                  isSubmittingBid ||
                  isSettling ||
                  isSessionPausedOrDone
                }
                onClick={handleUndoLastBid}
                className="w-full py-2.5 px-4 bg-surface-dark hover:bg-[#20272e] disabled:opacity-40 disabled:cursor-not-allowed border border-border-subtle hover:border-amber-accent/60 text-text-warm font-mono text-xs font-bold uppercase tracking-wider rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                <span className="material-symbols-outlined text-lg text-amber-accent">undo</span>
                <span>{isUndoingBid ? 'Reversing Last Bid...' : 'Undo Last Bid'}</span>
              </button>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={!currentLot || !activeLot?.leadingTeamId || isSubmittingBid || isUndoingBid}
                  onClick={() => setModalAction('SOLD')}
                  title={
                    !activeLot?.leadingTeamId
                      ? 'Record at least one valid bid before marking sold'
                      : 'Mark lot sold'
                  }
                  className="py-3 px-4 bg-green-accent/15 hover:bg-green-accent/25 disabled:opacity-40 disabled:cursor-not-allowed border border-green-accent/40 text-green-accent font-heading text-xl font-bold uppercase rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-xl">gavel</span>
                  <span>Mark Sold</span>
                </button>
                <button
                  type="button"
                  disabled={!currentLot || isSubmittingBid || isUndoingBid}
                  onClick={() => setModalAction('UNSOLD')}
                  className="py-3 px-4 bg-amber-accent/15 hover:bg-amber-accent/25 disabled:opacity-40 disabled:cursor-not-allowed border border-amber-accent/40 text-amber-accent font-heading text-xl font-bold uppercase rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-xl">close</span>
                  <span>Mark Unsold</span>
                </button>
              </div>
              <p className="font-mono text-xs text-text-muted text-center">
                {currentLot
                  ? 'Confirming Sold or Unsold concludes the active lot and clears the block.'
                  : 'Controls are on standby until a player is drawn.'}
              </p>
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
