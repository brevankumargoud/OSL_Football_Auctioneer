import React, { createContext, useContext, useReducer } from 'react';
import {
  AuctionState,
  AuctionAction,
  Player,
  AuctionHistoryItem,
  BidHistoryEntry,
} from '../types';
import {
  INITIAL_TEAMS,
  CAPTAINS,
  RETAINED_PLAYERS,
  SQUAD_PLAYERS,
  AUCTION_POOL_PLAYERS,
  INITIAL_UNSOLD_QUEUE,
  INITIAL_HISTORY,
} from '../data/mockData';

const initialState: AuctionState = {
  teams: INITIAL_TEAMS,
  players: AUCTION_POOL_PLAYERS,
  history: INITIAL_HISTORY,
  activePool: 'Pool A',
  currentLotId: null, // Starts clear until auctioneer draws next player
  currentBid: 8000,
  leadingTeam: null,
  selectedBiddingTeam: 'Ongole Guardians',
  poolABasePrice: 8000,
  poolBBasePrice: 4000,
  unsoldQueue: INITIAL_UNSOLD_QUEUE,
  currentLotBids: [],
  isLiveAuctionStarted: true,
};

function auctionReducer(state: AuctionState, action: AuctionAction): AuctionState {
  switch (action.type) {
    case 'SELECT_BIDDING_TEAM':
      return {
        ...state,
        selectedBiddingTeam: action.payload,
      };

    case 'DRAW_NEXT_PLAYER': {
      if (state.activePool === 'Unsold') {
        if (state.unsoldQueue.length === 0) {
          return state;
        }
        const [nextPlayerId, ...remainingQueue] = state.unsoldQueue;
        const player = state.players.find((p) => p.id === nextPlayerId);
        if (!player) return state;

        return {
          ...state,
          currentLotId: player.id,
          currentBid: player.basePrice,
          leadingTeam: null,
          currentLotBids: [],
          unsoldQueue: remainingQueue,
        };
      }

      // Regular pool draw: randomly select one eligible player from the active pool
      const eligible = state.players.filter(
        (p) => p.pool === state.activePool && p.status === 'available'
      );

      if (eligible.length === 0) {
        return state;
      }

      const randomIndex = Math.floor(Math.random() * eligible.length);
      const drawnPlayer = eligible[randomIndex];

      return {
        ...state,
        currentLotId: drawnPlayer.id,
        currentBid: drawnPlayer.basePrice,
        leadingTeam: null,
        currentLotBids: [],
      };
    }

    case 'RECORD_BID': {
      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(
        now.getMinutes()
      ).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

      const newBidEntry: BidHistoryEntry = {
        id: `bid-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        bidAmount: action.payload.amount,
        teamName: action.payload.team,
        timestamp: timeStr,
      };

      return {
        ...state,
        currentBid: action.payload.amount,
        leadingTeam: action.payload.team,
        currentLotBids: [...state.currentLotBids, newBidEntry],
      };
    }

    case 'MARK_SOLD': {
      if (!state.currentLotId) return state;
      const currentLot = state.players.find((p) => p.id === state.currentLotId);
      if (!currentLot) return state;

      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(
        now.getMinutes()
      ).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

      // Update team budget
      const updatedTeams = state.teams.map((t) => {
        if (t.name === action.payload.team) {
          const newSpent = t.spentPurse + action.payload.amount;
          return {
            ...t,
            spentPurse: newSpent,
            remainingPurse: t.initialPurse - newSpent,
            squadCount: t.squadCount + 1,
          };
        }
        return t;
      });

      // Update player status and record bid history
      const updatedPlayers = state.players.map((p) => {
        if (p.id === state.currentLotId) {
          return {
            ...p,
            status: 'sold' as const,
            soldPrice: action.payload.amount,
            winningTeam: action.payload.team,
            soldTime: timeStr,
            bidHistory: state.currentLotBids,
          };
        }
        return p;
      });

      const newHistoryItem: AuctionHistoryItem = {
        id: `h-${Date.now()}`,
        lotNumber: currentLot.lotNumber,
        playerName: currentLot.name,
        role: currentLot.role,
        pool: state.activePool === 'Unsold' ? 'Final Unsold' : currentLot.pool,
        outcome: 'sold',
        winningTeam: action.payload.team,
        finalPrice: action.payload.amount,
        time: timeStr,
      };

      // Clear current lot area and reset bidding
      return {
        ...state,
        teams: updatedTeams,
        players: updatedPlayers,
        history: [newHistoryItem, ...state.history],
        currentLotId: null,
        currentBid: 0,
        leadingTeam: null,
        currentLotBids: [],
      };
    }

    case 'MARK_UNSOLD': {
      if (!state.currentLotId) return state;
      const currentLot = state.players.find((p) => p.id === state.currentLotId);
      if (!currentLot) return state;

      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(
        now.getMinutes()
      ).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

      const updatedPlayers = state.players.map((p) => {
        if (p.id === state.currentLotId) {
          return {
            ...p,
            status: 'unsold' as const,
          };
        }
        return p;
      });

      const newHistoryItem: AuctionHistoryItem = {
        id: `h-${Date.now()}`,
        lotNumber: currentLot.lotNumber,
        playerName: currentLot.name,
        role: currentLot.role,
        pool: state.activePool === 'Unsold' ? 'Final Unsold' : currentLot.pool,
        outcome: 'unsold',
        time: timeStr,
      };

      // Push to unsold queue in FIFO order
      const newQueue = [...state.unsoldQueue, currentLot.id];

      // Clear current lot area
      return {
        ...state,
        players: updatedPlayers,
        history: [newHistoryItem, ...state.history],
        unsoldQueue: newQueue,
        currentLotId: null,
        currentBid: 0,
        leadingTeam: null,
        currentLotBids: [],
      };
    }

    case 'PROCEED_TO_POOL_B':
      return {
        ...state,
        activePool: 'Pool B',
        currentLotId: null,
        currentBid: state.poolBBasePrice,
        leadingTeam: null,
        currentLotBids: [],
      };

    case 'START_UNSOLD_AUCTION':
      return {
        ...state,
        activePool: 'Unsold',
        currentLotId: null,
        currentBid: 0,
        leadingTeam: null,
        currentLotBids: [],
      };

    case 'UPDATE_POOL_PRICE': {
      const { pool, price } = action.payload;
      const isPoolA = pool === 'Pool A';
      const updatedPlayers = state.players.map((p) => {
        if (p.pool === pool && p.status === 'available') {
          return { ...p, basePrice: price };
        }
        return p;
      });

      return {
        ...state,
        poolABasePrice: isPoolA ? price : state.poolABasePrice,
        poolBBasePrice: !isPoolA ? price : state.poolBBasePrice,
        players: updatedPlayers,
      };
    }

    case 'UPDATE_PLAYER_POOL': {
      const updatedPlayers = state.players.map((p) => {
        if (p.id === action.payload.playerId) {
          const newPrice =
            action.payload.pool === 'Pool A'
              ? state.poolABasePrice
              : state.poolBBasePrice;
          return {
            ...p,
            pool: action.payload.pool,
            basePrice: newPrice,
          };
        }
        return p;
      });

      return {
        ...state,
        players: updatedPlayers,
      };
    }

    case 'ADD_PLAYER': {
      const newPlayer: Player = {
        ...action.payload,
        id: `p-${Date.now()}`,
        status: 'available',
      };
      return {
        ...state,
        players: [...state.players, newPlayer],
      };
    }

    case 'REMOVE_PLAYER': {
      return {
        ...state,
        players: state.players.filter((p) => p.id !== action.payload),
      };
    }

    case 'START_AUCTION':
      return {
        ...state,
        isLiveAuctionStarted: true,
      };

    case 'RESET_AUCTION':
      return initialState;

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
  allSquadMembersForTeam: (teamName: string) => Player[];
}

const AuctionContext = createContext<AuctionContextType | undefined>(undefined);

export const AuctionProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [state, dispatch] = useReducer(auctionReducer, initialState);

  // Helper to fetch complete roster for a team (Captain + Retained + Sold in auction)
  const allSquadMembersForTeam = (teamName: string): Player[] => {
    const captain = CAPTAINS.find((c) => c.winningTeam === teamName);
    const retained = RETAINED_PLAYERS.filter((r) => r.winningTeam === teamName);
    const preSquad = SQUAD_PLAYERS.filter((s) => s.winningTeam === teamName);
    const dynamicSold = state.players.filter(
      (p) => p.status === 'sold' && p.winningTeam === teamName
    );

    const members: Player[] = [];
    if (captain) members.push(captain);
    members.push(...retained);
    members.push(...preSquad);
    members.push(...dynamicSold);

    return members;
  };

  return (
    <AuctionContext.Provider
      value={{
        state,
        dispatch,
        captains: CAPTAINS,
        retainedPlayers: RETAINED_PLAYERS,
        squadPlayers: SQUAD_PLAYERS,
        allSquadMembersForTeam,
      }}
    >
      {children}
    </AuctionContext.Provider>
  );
};

export function useAuction() {
  const context = useContext(AuctionContext);
  if (!context) {
    throw new Error('useAuction must be used within an AuctionProvider');
  }
  return context;
}
