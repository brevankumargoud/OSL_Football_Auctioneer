import React, { createContext, useContext, useReducer, useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  AuctionState,
  AuctionAction,
  ActiveAuctionPool,
  Player,
  PlayerPool,
  PlayerRole,
} from '../types';
import {
  mapBalanceToTeam,
  mapSquadMemberToPlayer,
} from '../lib/teamService';
import { auctionService, ActiveLotDetails } from '../lib/auctionService';
import { deletePlayerPhoto } from '../lib/storageService';
import { isSupabaseConfigured } from '../lib/supabaseClient';
import { resolvePlayerPhotoUrl } from '../lib/storageService';
import { useAuth } from './AuthContext';
import { measureAuctionAction } from '../utils/perfMonitor';
import { DbAuctionSession, DbPoolConfiguration, SessionStage } from '../types/database';
import type { SquadCompositionConfig } from '../utils/purseProtection';

function mapStageToActivePool(stage?: SessionStage | null): ActiveAuctionPool {
  if (stage === 'pool_a_unsold') return 'Pool A Unsold';
  if (stage === 'pool_b') return 'Pool B';
  if (stage === 'pool_b_unsold') return 'Pool B Unsold';
  if (stage === 'unsold_final' || stage === 'concluded') return 'Unsold';
  return 'Pool A';
}

function getInitialAuctionState(): AuctionState {
  return {
    teams: [],
    players: [],
    captains: [],
    retainedPlayers: [],
    squadPlayers: [],
    history: [],
    activePool: 'Pool A',
    currentLotId: null,
    activeLot: null,
    currentBid: 0,
    leadingTeam: null,
    selectedBiddingTeam: '',
    poolABasePrice: 8000,
    poolBBasePrice: 4000,
    poolConfigs: [],
    unsoldQueue: [],
    currentLotBids: [],
    isLiveAuctionStarted: false,
    activeSessionId: null,
    isDatabaseLoaded: false,
    dbError: null,
  };
}

function auctionReducer(state: AuctionState, action: AuctionAction): AuctionState {
  switch (action.type) {
    case 'SELECT_BIDDING_TEAM':
      return {
        ...state,
        selectedBiddingTeam: action.payload,
      };

    case 'HYDRATE_DATABASE_STATE': {
      const nextTeams = action.payload.teams;
      const hasCurrentSelected =
        state.selectedBiddingTeam &&
        nextTeams.some((t) => t.name === state.selectedBiddingTeam || t.id === state.selectedBiddingTeam);

      return {
        ...state,
        activeSessionId: action.payload.sessionId,
        activePool: action.payload.activePool,
        isLiveAuctionStarted: action.payload.isLiveAuctionStarted,
        isDatabaseLoaded: true,
        dbError: null,
        teams: nextTeams,
        players: action.payload.players,
        captains: action.payload.captains,
        retainedPlayers: action.payload.retainedPlayers,
        squadPlayers: action.payload.squadPlayers,
        history: action.payload.history,
        unsoldQueue: action.payload.unsoldQueue,
        poolConfigs: action.payload.poolConfigs,
        poolABasePrice: action.payload.poolABasePrice,
        poolBBasePrice: action.payload.poolBBasePrice,
        selectedBiddingTeam: hasCurrentSelected
          ? state.selectedBiddingTeam
          : nextTeams[0]?.name || '',
      };
    }

    case 'SET_DATABASE_ERROR':
      return {
        ...state,
        dbError: action.payload,
      };

    case 'SET_ACTIVE_LOT': {
      const lot = action.payload;
      if (!lot) {
        return {
          ...state,
          activeLot: null,
          currentLotId: null,
          currentBid: 0,
          leadingTeam: null,
          currentLotBids: [],
        };
      }
      return {
        ...state,
        activeLot: lot,
        currentLotId: lot.player?.id || lot.id,
        currentBid: lot.currentBid,
        leadingTeam: lot.leadingTeamName || null,
        currentLotBids: lot.bids || [],
      };
    }

    case 'APPLY_SESSION_STARTED': {
      return {
        ...state,
        activePool: action.payload.activePool,
        isLiveAuctionStarted: action.payload.isLiveAuctionStarted,
      };
    }

    case 'APPLY_BID_RECORDED': {
      if (!state.activeLot || state.activeLot.id !== action.payload.lotId) {
        return state;
      }
      const nextBids =
        action.payload.bid &&
        !state.currentLotBids.some((b) => b.id === action.payload.bid!.id)
          ? [...state.currentLotBids, action.payload.bid]
          : state.currentLotBids;
      const nextLot: ActiveLotDetails = {
        ...state.activeLot,
        currentBid: action.payload.currentBid,
        leadingTeamId: action.payload.leadingTeamId,
        leadingTeamName: action.payload.leadingTeamName,
        bids: nextBids,
      };
      return {
        ...state,
        activeLot: nextLot,
        currentBid: action.payload.currentBid,
        leadingTeam: action.payload.leadingTeamName || null,
        currentLotBids: nextBids,
      };
    }

    case 'APPLY_BID_UNDONE': {
      if (!state.activeLot || state.activeLot.id !== action.payload.lotId) {
        return state;
      }
      const nextBids = action.payload.undoneBidId
        ? state.currentLotBids.filter((b) => b.id !== action.payload.undoneBidId)
        : state.currentLotBids.slice(0, -1);
      const nextLot: ActiveLotDetails = {
        ...state.activeLot,
        currentBid: action.payload.currentBid,
        leadingTeamId: action.payload.leadingTeamId,
        leadingTeamName: action.payload.leadingTeamName,
        bids: nextBids,
      };
      return {
        ...state,
        activeLot: nextLot,
        currentBid: action.payload.currentBid,
        leadingTeam: action.payload.leadingTeamName || null,
        currentLotBids: nextBids,
      };
    }

    case 'APPLY_LOT_SOLD': {
      const { lot, winningTeamId, winningTeamName, finalPrice, historyItem } = action.payload;
      const soldPlayerId = lot.player?.id || null;

      const nextTeams = state.teams.map((t) => {
        if (t.id !== winningTeamId) return t;
        const nextSpent = t.spentPurse + finalPrice;
        return {
          ...t,
          spentPurse: nextSpent,
          remainingPurse: Math.max(0, t.remainingPurse - finalPrice),
          squadCount: t.squadCount + 1,
        };
      });

      const nextPlayers = soldPlayerId
        ? state.players.map((p) =>
            p.id === soldPlayerId
              ? {
                  ...p,
                  status: 'sold' as const,
                  soldPrice: finalPrice,
                  winningTeam: winningTeamName,
                  teamId: winningTeamId,
                  hasProtectedHistory: true,
                }
              : p
          )
        : state.players;

      const alreadyInSquad = soldPlayerId
        ? state.squadPlayers.some((sp) => sp.id === soldPlayerId)
        : false;
      const nextSquadPlayers =
        !alreadyInSquad && lot.player
          ? [
              ...state.squadPlayers,
              {
                id: lot.player.id,
                lotNumber: lot.lotNumber,
                name: lot.player.name,
                role: lot.player.role,
                roleDetail: lot.player.roleDetail,
                pool: lot.player.pool,
                basePrice: lot.basePrice,
                dept: lot.player.dept,
                photoUrl: lot.player.photoUrl,
                photoPath: lot.player.photoPath || undefined,
                status: 'sold' as const,
                soldPrice: finalPrice,
                winningTeam: winningTeamName,
                teamId: winningTeamId,
                soldTime: historyItem.time,
                isCaptain: false,
                isRetained: false,
                bidHistory: lot.bids || [],
              },
            ]
          : state.squadPlayers;

      const nextHistory = [
        historyItem,
        ...state.history.filter((h) => h.id !== historyItem.id),
      ];
      const nextUnsoldQueue = soldPlayerId
        ? state.unsoldQueue.filter((id) => id !== soldPlayerId)
        : state.unsoldQueue;

      return {
        ...state,
        teams: nextTeams,
        players: nextPlayers,
        squadPlayers: nextSquadPlayers,
        history: nextHistory,
        unsoldQueue: nextUnsoldQueue,
        activeLot: null,
        currentLotId: null,
        currentBid: 0,
        leadingTeam: null,
        currentLotBids: [],
      };
    }

    case 'APPLY_LOT_UNSOLD': {
      const { lot, historyItem, addToUnsoldQueuePlayerId } = action.payload;
      const unsoldPlayerId = lot.player?.id || null;

      const nextPlayers = unsoldPlayerId
        ? state.players.map((p) =>
            p.id === unsoldPlayerId
              ? {
                  ...p,
                  status: 'unsold' as const,
                  hasProtectedHistory: true,
                }
              : p
          )
        : state.players;

      const nextHistory = [
        historyItem,
        ...state.history.filter((h) => h.id !== historyItem.id),
      ];

      const nextUnsoldQueue =
        addToUnsoldQueuePlayerId && !state.unsoldQueue.includes(addToUnsoldQueuePlayerId)
          ? [...state.unsoldQueue, addToUnsoldQueuePlayerId]
          : state.unsoldQueue;

      return {
        ...state,
        players: nextPlayers,
        history: nextHistory,
        unsoldQueue: nextUnsoldQueue,
        activeLot: null,
        currentLotId: null,
        currentBid: 0,
        leadingTeam: null,
        currentLotBids: [],
      };
    }

    default:
      return state;
  }
}

interface AuctionContextType {
  state: AuctionState;
  dispatch: React.Dispatch<AuctionAction>;
  captains: Player[];
  retainedPlayers: Player[];
  squadPlayers: Player[];
  stagingPlayers: Player[];
  allSquadMembersForTeam: (teamIdentifier: string) => Player[];
  isLoading: boolean;
  error: string | null;
  activeSession: DbAuctionSession | null;
  activeLot: ActiveLotDetails | null;
  poolConfigs: DbPoolConfiguration[];
  setupInitialPurse: number;
  poolAUnsoldQueue: string[];
  poolBUnsoldQueue: string[];
  drawNextPlayer: () => Promise<ActiveLotDetails>;
  refreshActiveLot: () => Promise<ActiveLotDetails | null>;
  markLotSold: (lotId: string, winningTeamId: string, finalPrice: number) => Promise<any>;
  markLotUnsold: (lotId: string) => Promise<any>;
  recordBid: (lotId: string, teamId: string, amount: number) => Promise<any>;
  undoLastBid: (lotId: string) => Promise<any>;
  squadComposition: SquadCompositionConfig;
  setupSquadComposition: SquadCompositionConfig;
  updateSquadComposition: (payload: SquadCompositionConfig) => Promise<void>;
  createPlayer: (payload: {
    name: string;
    role: PlayerRole;
    pool: PlayerPool;
    roleDetail?: string;
    dept?: string;
    photoUrl?: string | null;
    photoPath?: string | null;
  }) => Promise<any>;
  updatePlayer: (
    playerId: string,
    payload: Partial<{
      name: string;
      role: PlayerRole;
      pool: PlayerPool;
      roleDetail: string;
      dept: string;
      photoUrl: string | null;
      photoPath: string | null;
    }>
  ) => Promise<void>;
  deletePlayer: (playerId: string) => Promise<void>;
  updatePoolConfigurations: (
    configurations: Array<{
      poolName: 'Pool A' | 'Pool B' | 'Unsold Final';
      basePrice: number;
      minBidIncrement: number;
    }>
  ) => Promise<void>;
  startSession: () => Promise<void>;
  pauseSession: () => Promise<void>;
  resumeSession: () => Promise<void>;
  stopSession: () => Promise<void>;
  transitionStage: (nextStage: SessionStage) => Promise<void>;
  updateSessionInitialPurse: (initialPursePerTeam: number) => Promise<void>;
  addRetainedPlayer: (
    teamId: string,
    payload: {
      name: string;
      role: PlayerRole;
      photoPath?: string | null;
      playerId?: string | null;
    }
  ) => Promise<void>;
  removeRetainedPlayer: (teamId: string, playerId: string) => Promise<void>;
  createAndStartNewSession: (payload?: { title?: string; seasonLabel?: string }) => Promise<void>;
  emergencyRemoveStagedPlayers: () => Promise<{
    deletedCount: number;
    preservedProtectedCount: number;
  }>;
  resetEntireAuctionData: () => Promise<{
    freshSessionId: string;
    deletedPhotoCount: number;
  }>;
  refreshData: () => Promise<void>;
}

const AuctionContext = createContext<AuctionContextType | undefined>(undefined);

export const AuctionProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { status: authStatus, isAdmin, isCaptain } = useAuth();
  const isAuthenticated = isAdmin || isCaptain;
  const [state, dispatch] = useReducer(auctionReducer, undefined, getInitialAuctionState);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<DbAuctionSession | null>(null);
  const [setupInitialPurse, setSetupInitialPurse] = useState<number>(100000);
  const [setupSquadComposition, setSetupSquadComposition] = useState<SquadCompositionConfig>({
    minSquadSize: 1,
    minPoolAPlayers: null,
    minPoolBPlayers: 0,
    exactPoolAAllocation: false,
  });
  const [poolAUnsoldQueue, setPoolAUnsoldQueue] = useState<string[]>([]);
  const [poolBUnsoldQueue, setPoolBUnsoldQueue] = useState<string[]>([]);
  const [stagingPlayers, setStagingPlayers] = useState<Player[]>([]);

  const requestIdRef = useRef<number>(0);
  const inFlightPromiseRef = useRef<Promise<void> | null>(null);

  const loadDatabaseData = useCallback(async (force: boolean = false): Promise<void> => {
    if (!force && inFlightPromiseRef.current) {
      return inFlightPromiseRef.current;
    }

    const currentRequestId = ++requestIdRef.current;
    setIsLoading(true);
    setError(null);

    if (!isSupabaseConfigured()) {
      const msg = 'Supabase environment variables (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) are not configured.';
      if (currentRequestId === requestIdRef.current) {
        setError(msg);
        dispatch({ type: 'SET_DATABASE_ERROR', payload: msg });
        setIsLoading(false);
      }
      return;
    }

    const task = (async () => {
      try {
        // Consolidated single-request bootstrap (replaces 1 + 8 request waterfall)
        const bootstrap = await auctionService.getBootstrap();

        if (currentRequestId !== requestIdRef.current) return;

        const session = (bootstrap?.session as DbAuctionSession) || null;

        if (!session) {
          const msg = 'No active auction session found in database.';
          setActiveSession(null);
          setError(msg);
          dispatch({
            type: 'HYDRATE_DATABASE_STATE',
            payload: {
              sessionId: null,
              activePool: 'Pool A',
              isLiveAuctionStarted: false,
              teams: [],
              players: [],
              captains: [],
              retainedPlayers: [],
              squadPlayers: [],
              history: [],
              unsoldQueue: [],
              poolConfigs: [],
              poolABasePrice: 8000,
              poolBBasePrice: 4000,
            },
          });
          dispatch({ type: 'SET_DATABASE_ERROR', payload: msg });
          return;
        }

        setActiveSession(session);

        const rawBalances = bootstrap.balances || [];
        const rawSquads = bootstrap.squads || [];
        const activeLot = (bootstrap.activeLot as ActiveLotDetails | null) || null;
        const players: Player[] = (bootstrap.players || []).map((p: Player) => ({
          ...p,
          photoUrl: resolvePlayerPhotoUrl(p.photoPath, p.photoUrl) || undefined,
        }));
        const stagedPlayers: Player[] = (bootstrap.stagingPlayers || []).map((p: Player) => ({
          ...p,
          photoUrl: resolvePlayerPhotoUrl(p.photoPath, p.photoUrl) || undefined,
        }));
        const history = (bootstrap.history || []).map((item: any) => ({
          ...item,
          photoUrl: resolvePlayerPhotoUrl(item.photoPath, item.photoUrl) || undefined,
        }));
        const poolConfigs: DbPoolConfiguration[] = bootstrap.poolConfigs || [];
        const setupSettings = bootstrap.setupSettings || {
          initialPursePerTeam: 100000,
          minSquadSize: 1,
          minPoolAPlayers: null,
          minPoolBPlayers: 0,
          exactPoolAAllocation: false,
        };

        setStagingPlayers(stagedPlayers);
        setSetupInitialPurse(Number(setupSettings.initialPursePerTeam || 100000));
        setSetupSquadComposition({
          minSquadSize: Number(setupSettings.minSquadSize ?? 1),
          minPoolAPlayers:
            setupSettings.minPoolAPlayers === null || setupSettings.minPoolAPlayers === undefined
              ? null
              : Number(setupSettings.minPoolAPlayers),
          minPoolBPlayers: Number(setupSettings.minPoolBPlayers ?? 0),
          exactPoolAAllocation: Boolean(setupSettings.exactPoolAAllocation),
        });
        setPoolAUnsoldQueue(bootstrap.poolAUnsoldQueue || []);
        setPoolBUnsoldQueue(bootstrap.poolBUnsoldQueue || []);

        const mappedTeams = rawBalances.map(mapBalanceToTeam);
        const mappedSquadPlayers = rawSquads.map(mapSquadMemberToPlayer);
        const mappedCaptains = mappedSquadPlayers.filter((p: Player) => p.isCaptain);
        const mappedRetained = mappedSquadPlayers.filter((p: Player) => p.isRetained);

        const poolAConfig = poolConfigs.find((c) => c.pool_name === 'Pool A');
        const poolBConfig = poolConfigs.find((c) => c.pool_name === 'Pool B');

        dispatch({
          type: 'HYDRATE_DATABASE_STATE',
          payload: {
            sessionId: session.id,
            activePool: mapStageToActivePool(session.active_stage),
            isLiveAuctionStarted: Boolean(session.is_live_started || session.status === 'live'),
            teams: mappedTeams,
            players,
            captains: mappedCaptains,
            retainedPlayers: mappedRetained,
            squadPlayers: mappedSquadPlayers,
            history,
            unsoldQueue: bootstrap.unsoldQueue || [],
            poolConfigs,
            poolABasePrice: poolAConfig ? Number(poolAConfig.base_price) : 8000,
            poolBBasePrice: poolBConfig ? Number(poolBConfig.base_price) : 4000,
          },
        });
        dispatch({
          type: 'SET_ACTIVE_LOT',
          payload: activeLot,
        });
        setError(null);
      } catch (err: any) {
        if (currentRequestId !== requestIdRef.current) return;
        console.error('Failed to hydrate auction state from Supabase:', err);
        const msg = err?.message || 'Failed to retrieve auction data from database.';
        setError(msg);
        dispatch({ type: 'SET_DATABASE_ERROR', payload: msg });
      } finally {
        if (currentRequestId === requestIdRef.current) {
          setIsLoading(false);
          inFlightPromiseRef.current = null;
        }
      }
    })();

    inFlightPromiseRef.current = task;
    return task;
  }, []);

  // Gate initial auction data hydration on authentication so /login triggers 0 API calls (PERF-11)
  useEffect(() => {
    try {
      localStorage.removeItem('osl_auction_state');
    } catch {
      // Ignore storage cleanup errors
    }
    if (authStatus === 'loading') return;
    if (!isAuthenticated) {
      setIsLoading(false);
      return;
    }
    loadDatabaseData();
  }, [authStatus, isAuthenticated, loadDatabaseData]);

  const drawNextPlayer = useCallback(async (): Promise<ActiveLotDetails> => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) {
      throw new Error('No active auction session found to draw next player.');
    }
    return measureAuctionAction('drawNextPlayer', async () => {
      const { lot, session: updatedSession } = await auctionService.drawNextPlayer(sessId);
      if (updatedSession) {
        setActiveSession(updatedSession);
        dispatch({
          type: 'APPLY_SESSION_STARTED',
          payload: {
            activePool: mapStageToActivePool(updatedSession.active_stage),
            isLiveAuctionStarted: Boolean(
              updatedSession.is_live_started || updatedSession.status === 'live'
            ),
          },
        });
      }
      dispatch({ type: 'SET_ACTIVE_LOT', payload: lot });
      return lot;
    });
  }, [activeSession?.id, state.activeSessionId]);

  const refreshActiveLot = useCallback(async (): Promise<ActiveLotDetails | null> => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) return null;
    const lot = await auctionService.getActiveLot(sessId);
    dispatch({ type: 'SET_ACTIVE_LOT', payload: lot });
    return lot;
  }, [activeSession?.id, state.activeSessionId]);

  const markLotSold = useCallback(
    async (lotId: string, winningTeamId: string, finalPrice: number) => {
      return measureAuctionAction('markLotSold', async () => {
        const res = await auctionService.markLotSold(lotId, winningTeamId, finalPrice);
        const lotSnapshot = state.activeLot && state.activeLot.id === lotId ? state.activeLot : null;
        if (lotSnapshot && res?.status !== 'already_settled') {
          const winningTeamName =
            res?.result?.winning_team ||
            lotSnapshot.leadingTeamName ||
            state.teams.find((t) => t.id === winningTeamId)?.name ||
            'Unknown Team';
          const now = new Date();
          const historyItem = {
            id: lotSnapshot.id,
            lotNumber: lotSnapshot.lotNumber,
            playerId: lotSnapshot.player?.id,
            playerName: lotSnapshot.player?.name || 'Unknown Player',
            role: lotSnapshot.player?.role || 'Midfielder',
            roleDetail: lotSnapshot.player?.roleDetail,
            pool:
              (lotSnapshot.poolAtDraw as string) === 'Unsold Final'
                ? 'Final Unsold'
                : lotSnapshot.poolAtDraw,
            outcome: 'sold' as const,
            basePrice: lotSnapshot.basePrice,
            winningTeam: winningTeamName,
            finalPrice,
            photoUrl: lotSnapshot.player?.photoUrl || undefined,
            photoPath: lotSnapshot.player?.photoPath || null,
            bids: lotSnapshot.bids || [],
            time: now.toLocaleTimeString('en-IN', { hour12: false }),
            settledAt: now.toISOString(),
            finalizedAt: now.getTime(),
          };
          dispatch({
            type: 'APPLY_LOT_SOLD',
            payload: {
              lot: lotSnapshot,
              winningTeamId,
              winningTeamName,
              finalPrice,
              historyItem,
            },
          });
          if (lotSnapshot.player?.id) {
            setPoolAUnsoldQueue((prev) => prev.filter((id) => id !== lotSnapshot.player!.id));
            setPoolBUnsoldQueue((prev) => prev.filter((id) => id !== lotSnapshot.player!.id));
          }
        } else {
          dispatch({ type: 'SET_ACTIVE_LOT', payload: null });
          await loadDatabaseData(true);
        }
        return res;
      });
    },
    [state.activeLot, state.teams, loadDatabaseData]
  );

  const markLotUnsold = useCallback(
    async (lotId: string) => {
      return measureAuctionAction('markLotUnsold', async () => {
        const res = await auctionService.markLotUnsold(lotId);
        const lotSnapshot = state.activeLot && state.activeLot.id === lotId ? state.activeLot : null;
        if (lotSnapshot && res?.status !== 'already_unsold') {
          const now = new Date();
          const playerId = lotSnapshot.player?.id || null;
          const isRound1PoolA = lotSnapshot.poolAtDraw === 'Pool A';
          const isRound1PoolB = lotSnapshot.poolAtDraw === 'Pool B';
          const historyItem = {
            id: lotSnapshot.id,
            lotNumber: lotSnapshot.lotNumber,
            playerId: playerId || undefined,
            playerName: lotSnapshot.player?.name || 'Unknown Player',
            role: lotSnapshot.player?.role || 'Midfielder',
            roleDetail: lotSnapshot.player?.roleDetail,
            pool:
              (lotSnapshot.poolAtDraw as string) === 'Unsold Final'
                ? 'Final Unsold'
                : lotSnapshot.poolAtDraw,
            outcome: 'unsold' as const,
            basePrice: lotSnapshot.basePrice,
            photoUrl: lotSnapshot.player?.photoUrl || undefined,
            photoPath: lotSnapshot.player?.photoPath || null,
            bids: lotSnapshot.bids || [],
            time: now.toLocaleTimeString('en-IN', { hour12: false }),
            settledAt: now.toISOString(),
            finalizedAt: now.getTime(),
          };
          dispatch({
            type: 'APPLY_LOT_UNSOLD',
            payload: {
              lot: lotSnapshot,
              historyItem,
              addToUnsoldQueuePlayerId:
                playerId && (isRound1PoolA || isRound1PoolB) ? playerId : null,
            },
          });
          if (playerId && isRound1PoolA) {
            setPoolAUnsoldQueue((prev) => (prev.includes(playerId) ? prev : [...prev, playerId]));
          } else if (playerId && isRound1PoolB) {
            setPoolBUnsoldQueue((prev) => (prev.includes(playerId) ? prev : [...prev, playerId]));
          } else if (playerId) {
            // Cleared round 2 unsold lot — remove from active unsold queue
            setPoolAUnsoldQueue((prev) => prev.filter((id) => id !== playerId));
            setPoolBUnsoldQueue((prev) => prev.filter((id) => id !== playerId));
          }
        } else {
          dispatch({ type: 'SET_ACTIVE_LOT', payload: null });
          await loadDatabaseData(true);
        }
        return res;
      });
    },
    [state.activeLot, loadDatabaseData]
  );

  const recordBid = useCallback(
    async (lotId: string, teamId: string, amount: number) => {
      return measureAuctionAction('recordBid', async () => {
        const res = await auctionService.recordBid(lotId, teamId, amount);
        if (res?.activeLotUpdate) {
          dispatch({
            type: 'APPLY_BID_RECORDED',
            payload: {
              lotId: res.activeLotUpdate.lotId,
              currentBid: res.activeLotUpdate.currentBid,
              leadingTeamId: res.activeLotUpdate.leadingTeamId,
              leadingTeamName: res.activeLotUpdate.leadingTeamName,
              bid: res.bid || null,
            },
          });
        } else {
          await refreshActiveLot();
        }
        return res;
      });
    },
    [refreshActiveLot]
  );

  const undoLastBid = useCallback(
    async (lotId: string) => {
      return measureAuctionAction('undoLastBid', async () => {
        const res = await auctionService.undoLastBid(lotId);
        if (res?.activeLotUpdate) {
          dispatch({
            type: 'APPLY_BID_UNDONE',
            payload: {
              lotId: res.activeLotUpdate.lotId,
              undoneBidId: res.activeLotUpdate.undoneBidId,
              currentBid: res.activeLotUpdate.currentBid,
              leadingTeamId: res.activeLotUpdate.leadingTeamId,
              leadingTeamName: res.activeLotUpdate.leadingTeamName,
            },
          });
        } else {
          await refreshActiveLot();
        }
        return res;
      });
    },
    [refreshActiveLot]
  );

  const createPlayer = useCallback(
    async (payload: {
      name: string;
      role: PlayerRole;
      pool: PlayerPool;
      roleDetail?: string;
      dept?: string;
      photoUrl?: string | null;
      photoPath?: string | null;
    }) => {
      return measureAuctionAction('createPlayer', async () => {
        const res = await auctionService.createPlayer(payload);
        const inserted = res?.player;
        if (inserted?.id) {
          const basePrice =
            inserted.pool === 'Pool A' ? state.poolABasePrice : state.poolBBasePrice;
          const mapped: Player = {
            id: inserted.id,
            lotNumber: stagingPlayers.length + 1,
            name: inserted.name,
            role: inserted.role,
            roleDetail: inserted.role_detail || inserted.role,
            pool: inserted.pool,
            basePrice,
            dept: inserted.dept || undefined,
            photoUrl:
              resolvePlayerPhotoUrl(inserted.photo_path, inserted.photo_url) || undefined,
            photoPath: inserted.photo_path || undefined,
            status: 'available',
            isCaptain: false,
            isRetained: false,
            hasProtectedHistory: false,
          };
          setStagingPlayers((prev) => [...prev, mapped]);
        } else {
          await loadDatabaseData(true);
        }
        return inserted;
      });
    },
    [state.poolABasePrice, state.poolBBasePrice, stagingPlayers.length, loadDatabaseData]
  );

  const updatePlayer = useCallback(
    async (
      playerId: string,
      payload: Partial<{
        name: string;
        role: PlayerRole;
        pool: PlayerPool;
        roleDetail: string;
        dept: string;
        photoUrl: string | null;
        photoPath: string | null;
      }>
    ) => {
      return measureAuctionAction('updatePlayer', async () => {
        const res = await auctionService.updatePlayer(playerId, payload);
        const updated = res?.player;
        if (updated?.id) {
          const basePrice =
            updated.pool === 'Pool A' ? state.poolABasePrice : state.poolBBasePrice;
          setStagingPlayers((prev) =>
            prev.map((p) =>
              p.id === updated.id
                ? {
                    ...p,
                    name: updated.name,
                    role: updated.role,
                    roleDetail: updated.role_detail || updated.role,
                    pool: updated.pool,
                    basePrice,
                    dept: updated.dept || undefined,
                    photoUrl:
                      resolvePlayerPhotoUrl(updated.photo_path, updated.photo_url) || undefined,
                    photoPath: updated.photo_path || undefined,
                  }
                : p
            )
          );
        } else {
          await loadDatabaseData(true);
        }
      });
    },
    [state.poolABasePrice, state.poolBBasePrice, loadDatabaseData]
  );

  const deletePlayer = useCallback(
    async (playerId: string) => {
      const res = await auctionService.deletePlayer(playerId);
      if (res?.deletedPhotoPath) {
        await deletePlayerPhoto(res.deletedPhotoPath);
      }
      setStagingPlayers((prev) => prev.filter((p) => p.id !== playerId));
    },
    []
  );

  const updatePoolConfigurations = useCallback(
    async (
      configurations: Array<{
        poolName: 'Pool A' | 'Pool B' | 'Unsold Final';
        basePrice: number;
        minBidIncrement: number;
      }>
    ) => {
      const sessId = activeSession?.id || state.activeSessionId;
      if (!sessId) throw new Error('No active auction session found.');
      await auctionService.updatePoolConfigurations(sessId, configurations);
      await loadDatabaseData(true);
    },
    [activeSession?.id, state.activeSessionId, loadDatabaseData]
  );

  const startSession = useCallback(async () => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) throw new Error('No active auction session found.');
    await auctionService.startSession(sessId);
    await loadDatabaseData(true);
  }, [activeSession?.id, state.activeSessionId, loadDatabaseData]);

  const pauseSession = useCallback(async () => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) throw new Error('No active auction session found.');
    await auctionService.pauseSession(sessId);
    await loadDatabaseData(true);
  }, [activeSession?.id, state.activeSessionId, loadDatabaseData]);

  const resumeSession = useCallback(async () => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) throw new Error('No active auction session found.');
    await auctionService.resumeSession(sessId);
    await loadDatabaseData(true);
  }, [activeSession?.id, state.activeSessionId, loadDatabaseData]);

  const stopSession = useCallback(async () => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) throw new Error('No active auction session found.');
    await auctionService.stopSession(sessId);
    await loadDatabaseData(true);
  }, [activeSession?.id, state.activeSessionId, loadDatabaseData]);

  const transitionStage = useCallback(
    async (nextStage: SessionStage) => {
      const sessId = activeSession?.id || state.activeSessionId;
      if (!sessId) throw new Error('No active auction session found.');
      await auctionService.transitionStage(sessId, nextStage);
      await loadDatabaseData(true);
    },
    [activeSession?.id, state.activeSessionId, loadDatabaseData]
  );

  const updateSessionInitialPurse = useCallback(
    async (initialPursePerTeam: number) => {
      const updated = await auctionService.updateSetupSettings(initialPursePerTeam);
      setSetupInitialPurse(Number(updated.initialPursePerTeam));
    },
    []
  );

  const squadComposition: SquadCompositionConfig = {
    minSquadSize: Number(activeSession?.min_squad_size ?? 1),
    minPoolAPlayers:
      activeSession?.min_pool_a_players === null ||
      activeSession?.min_pool_a_players === undefined
        ? null
        : Number(activeSession.min_pool_a_players),
    minPoolBPlayers: Number(activeSession?.min_pool_b_players ?? 0),
    exactPoolAAllocation: Boolean(activeSession?.exact_pool_a_allocation),
  };

  const updateSquadComposition = useCallback(
    async (payload: SquadCompositionConfig) => {
      const targetSession =
        activeSession && activeSession.status !== 'completed' ? activeSession : null;

      if (targetSession) {
        const updatedSession = await auctionService.updateSquadComposition(
          targetSession.id,
          payload
        );
        if (updatedSession) {
          setActiveSession(updatedSession);
        }
        setSetupSquadComposition(payload);
        await loadDatabaseData(true);
      } else {
        const saved = await auctionService.updateSetupSquadComposition(payload);
        setSetupSquadComposition(saved);
      }
    },
    [activeSession, loadDatabaseData]
  );

  const addRetainedPlayer = useCallback(
    async (
      teamId: string,
      payload: {
        name: string;
        role: PlayerRole;
        photoPath?: string | null;
        playerId?: string | null;
      }
    ) => {
      const sessId = activeSession?.id || state.activeSessionId;
      if (!sessId) throw new Error('No active auction session found.');
      await auctionService.addRetainedPlayer(teamId, {
        sessionId: sessId,
        ...payload,
      });
      await loadDatabaseData(true);
    },
    [activeSession?.id, state.activeSessionId, loadDatabaseData]
  );

  const removeRetainedPlayer = useCallback(
    async (teamId: string, playerId: string) => {
      const sessId = activeSession?.id || state.activeSessionId;
      if (!sessId) throw new Error('No active auction session found.');
      await auctionService.removeRetainedPlayer(teamId, playerId, sessId);
      await loadDatabaseData(true);
    },
    [activeSession?.id, state.activeSessionId, loadDatabaseData]
  );

  const createAndStartNewSession = useCallback(
    async (payload?: { title?: string; seasonLabel?: string }) => {
      await auctionService.createAndStartNewSession(payload);
      await loadDatabaseData(true);
    },
    [loadDatabaseData]
  );

  const emergencyRemoveStagedPlayers = useCallback(async () => {
    const res = await auctionService.emergencyRemoveStagedPlayers();
    if (Array.isArray(res.deletedPhotoPaths)) {
      await Promise.all(res.deletedPhotoPaths.map((p) => deletePlayerPhoto(p)));
    }
    await loadDatabaseData(true);
    return {
      deletedCount: res.deletedCount,
      preservedProtectedCount: res.preservedProtectedCount,
    };
  }, [loadDatabaseData]);

  const resetEntireAuctionData = useCallback(async () => {
    try {
      const res = await auctionService.resetEntireAuctionData();
      if (typeof window !== 'undefined') {
        localStorage.removeItem('osl_auction_state');
      }
      setPoolAUnsoldQueue([]);
      setPoolBUnsoldQueue([]);
      setStagingPlayers([]);
      await loadDatabaseData(true);
      return {
        freshSessionId: res.freshSessionId,
        deletedPhotoCount: res.deletedPhotoCount,
      };
    } catch (err) {
      // Refresh state even on partial storage failure so stale DB records never reappear
      if (typeof window !== 'undefined') {
        localStorage.removeItem('osl_auction_state');
      }
      await loadDatabaseData(true).catch(() => {});
      throw err;
    }
  }, [loadDatabaseData]);

  const allSquadMembersForTeam = useCallback(
    (teamIdentifier: string): Player[] => {
      if (!teamIdentifier) return [];

      const normalized = teamIdentifier.trim().toLowerCase();
      const matchTeam = (p: Player) =>
        p.teamId === teamIdentifier ||
        (p.winningTeam && p.winningTeam.trim().toLowerCase() === normalized);

      const captain = state.captains.find(matchTeam);
      const retained = state.retainedPlayers.filter(matchTeam);
      const preSquad = state.squadPlayers.filter(matchTeam);

      const members: Player[] = [];
      const seenIds = new Set<string>();

      const addMember = (p: Player) => {
        if (!seenIds.has(p.id)) {
          seenIds.add(p.id);
          members.push(p);
        }
      };

      if (captain) addMember(captain);
      retained.forEach(addMember);
      preSquad.forEach(addMember);

      return members;
    },
    [state.captains, state.retainedPlayers, state.squadPlayers]
  );

  const refreshData = useCallback(() => loadDatabaseData(true), [loadDatabaseData]);

  const contextValue = useMemo<AuctionContextType>(
    () => ({
      state,
      dispatch,
      captains: state.captains,
      retainedPlayers: state.retainedPlayers,
      squadPlayers: state.squadPlayers,
      stagingPlayers,
      allSquadMembersForTeam,
      isLoading,
      error,
      activeSession,
      activeLot: state.activeLot || null,
      poolConfigs: state.poolConfigs,
      setupInitialPurse,
      poolAUnsoldQueue,
      poolBUnsoldQueue,
      drawNextPlayer,
      refreshActiveLot,
      markLotSold,
      markLotUnsold,
      recordBid,
      undoLastBid,
      squadComposition,
      setupSquadComposition,
      updateSquadComposition,
      createPlayer,
      updatePlayer,
      deletePlayer,
      updatePoolConfigurations,
      startSession,
      pauseSession,
      resumeSession,
      stopSession,
      transitionStage,
      updateSessionInitialPurse,
      addRetainedPlayer,
      removeRetainedPlayer,
      createAndStartNewSession,
      emergencyRemoveStagedPlayers,
      resetEntireAuctionData,
      refreshData,
    }),
    [
      state,
      stagingPlayers,
      allSquadMembersForTeam,
      isLoading,
      error,
      activeSession,
      setupInitialPurse,
      poolAUnsoldQueue,
      poolBUnsoldQueue,
      drawNextPlayer,
      refreshActiveLot,
      markLotSold,
      markLotUnsold,
      recordBid,
      undoLastBid,
      squadComposition.minSquadSize,
      squadComposition.minPoolAPlayers,
      squadComposition.minPoolBPlayers,
      squadComposition.exactPoolAAllocation,
      setupSquadComposition,
      updateSquadComposition,
      createPlayer,
      updatePlayer,
      deletePlayer,
      updatePoolConfigurations,
      startSession,
      pauseSession,
      resumeSession,
      stopSession,
      transitionStage,
      updateSessionInitialPurse,
      addRetainedPlayer,
      removeRetainedPlayer,
      createAndStartNewSession,
      emergencyRemoveStagedPlayers,
      resetEntireAuctionData,
      refreshData,
    ]
  );

  return (
    <AuctionContext.Provider value={contextValue}>
      {children}
    </AuctionContext.Provider>
  );
};

export function useAuction() {
  const context = useContext(AuctionContext);
  if (!context) {
    throw new Error('useAuction must be used within an Auth/AuctionProvider');
  }
  return context;
}
