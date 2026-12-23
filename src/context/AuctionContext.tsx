import React, { createContext, useContext, useReducer, useEffect, useState, useCallback, useRef } from 'react';
import {
  AuctionState,
  AuctionAction,
  ActiveAuctionPool,
  Player,
  PlayerPool,
  PlayerRole,
} from '../types';
import {
  teamService,
  mapBalanceToTeam,
  mapSquadMemberToPlayer,
} from '../lib/teamService';
import { auctionService, ActiveLotDetails } from '../lib/auctionService';
import { deletePlayerPhoto } from '../lib/storageService';
import { isSupabaseConfigured } from '../lib/supabaseClient';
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
        const session = await teamService.getActiveSession();

        if (currentRequestId !== requestIdRef.current) return;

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

        const [rawBalances, rawSquads, activeLot, players, stagedPlayers, lotHistoryRes, poolConfigs, setupSettings] =
          await Promise.all([
            teamService.getTeamPurseBalances(session.id),
            teamService.getSquadMembers(session.id),
            auctionService.getActiveLot(session.id).catch((err) => {
              console.warn('[AuctionContext] Could not fetch active lot:', err);
              return null;
            }),
            auctionService.getPlayers(session.id),
            auctionService.getStagingPlayers(session.id).catch((err) => {
              console.error('[AuctionContext] Failed to fetch staging players:', err);
              return [];
            }),
            auctionService.getLotHistory(session.id),
            auctionService.getPoolConfigurations(session.id),
            auctionService.getSetupSettings().catch(() => ({
              initialPursePerTeam: 100000,
              minSquadSize: 1,
              minPoolAPlayers: null,
              minPoolBPlayers: 0,
              exactPoolAAllocation: false,
            })),
          ]);

        if (currentRequestId !== requestIdRef.current) return;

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
        setPoolAUnsoldQueue(lotHistoryRes.poolAUnsoldQueue);
        setPoolBUnsoldQueue(lotHistoryRes.poolBUnsoldQueue);

        const mappedTeams = rawBalances.map(mapBalanceToTeam);
        const mappedSquadPlayers = rawSquads.map(mapSquadMemberToPlayer);
        const mappedCaptains = mappedSquadPlayers.filter((p) => p.isCaptain);
        const mappedRetained = mappedSquadPlayers.filter((p) => p.isRetained);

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
            history: lotHistoryRes.history,
            unsoldQueue: lotHistoryRes.unsoldQueue,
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

  useEffect(() => {
    try {
      localStorage.removeItem('osl_auction_state');
    } catch {
      // Ignore storage cleanup errors
    }
    loadDatabaseData();
  }, [loadDatabaseData]);

  const drawNextPlayer = useCallback(async (): Promise<ActiveLotDetails> => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) {
      throw new Error('No active auction session found to draw next player.');
    }
    const lot = await auctionService.drawNextPlayer(sessId);
    await loadDatabaseData(true);
    return lot;
  }, [activeSession?.id, state.activeSessionId, loadDatabaseData]);

  const refreshActiveLot = useCallback(async (): Promise<ActiveLotDetails | null> => {
    const sessId = activeSession?.id || state.activeSessionId;
    if (!sessId) return null;
    const lot = await auctionService.getActiveLot(sessId);
    dispatch({ type: 'SET_ACTIVE_LOT', payload: lot });
    return lot;
  }, [activeSession?.id, state.activeSessionId]);

  const markLotSold = useCallback(
    async (lotId: string, winningTeamId: string, finalPrice: number) => {
      const res = await auctionService.markLotSold(lotId, winningTeamId, finalPrice);
      dispatch({ type: 'SET_ACTIVE_LOT', payload: null });
      await loadDatabaseData(true);
      return res;
    },
    [loadDatabaseData]
  );

  const markLotUnsold = useCallback(
    async (lotId: string) => {
      const res = await auctionService.markLotUnsold(lotId);
      dispatch({ type: 'SET_ACTIVE_LOT', payload: null });
      await loadDatabaseData(true);
      return res;
    },
    [loadDatabaseData]
  );

  const recordBid = useCallback(
    async (lotId: string, teamId: string, amount: number) => {
      const res = await auctionService.recordBid(lotId, teamId, amount);
      await refreshActiveLot();
      return res;
    },
    [refreshActiveLot]
  );

  const undoLastBid = useCallback(
    async (lotId: string) => {
      const res = await auctionService.undoLastBid(lotId);
      await refreshActiveLot();
      return res;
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
      const res = await auctionService.createPlayer(payload);
      await loadDatabaseData(true);
      return res?.player;
    },
    [loadDatabaseData]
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
      await auctionService.updatePlayer(playerId, payload);
      await loadDatabaseData(true);
    },
    [loadDatabaseData]
  );

  const deletePlayer = useCallback(
    async (playerId: string) => {
      const res = await auctionService.deletePlayer(playerId);
      if (res?.deletedPhotoPath) {
        await deletePlayerPhoto(res.deletedPhotoPath);
      }
      await loadDatabaseData(true);
    },
    [loadDatabaseData]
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

  const allSquadMembersForTeam = (teamIdentifier: string): Player[] => {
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
  };

  return (
    <AuctionContext.Provider
      value={{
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
        refreshData: () => loadDatabaseData(true),
      }}
    >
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
