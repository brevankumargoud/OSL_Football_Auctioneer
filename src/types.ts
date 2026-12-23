import type { DbPoolConfiguration } from './types/database';

export type PlayerRole = 'Forward' | 'Midfielder' | 'Defender' | 'Goalkeeper';

export type PlayerPool = 'Pool A' | 'Pool B';

export type PlayerStatus = 'available' | 'sold' | 'unsold';

export interface BidHistoryEntry {
  id: string;
  bidAmount: number;
  teamName: string;
  timestamp: string;
}

export interface Player {
  id: string;
  lotNumber: number;
  name: string;
  role: PlayerRole;
  roleDetail?: string; // e.g. "Striker", "CB", "CAM", "LW", "RW", "CDM"
  pool: PlayerPool;
  basePrice: number;
  dept?: string;
  photoUrl?: string;
  photoPath?: string;
  status: PlayerStatus;
  soldPrice?: number;
  winningTeam?: string;
  teamId?: string; // Database UUID of team
  soldTime?: string;
  isCaptain?: boolean;
  isRetained?: boolean;
  hasProtectedHistory?: boolean;
  bidHistory?: BidHistoryEntry[];
}

export interface Team {
  id: string;
  name: string;
  shortCode: string;
  captainName: string;
  captainRole: PlayerRole;
  captainPhotoPath?: string | null;
  captainPhotoUrl?: string;
  logoPath?: string | null;
  logoUrl?: string;
  isActive?: boolean;
  initialPurse: number;
  spentPurse: number;
  remainingPurse: number;
  squadCount: number;
}

export interface AuctionHistoryItem {
  id: string;
  lotNumber: number;
  playerId?: string;
  playerName: string;
  role: string;
  roleDetail?: string;
  pool: string;
  outcome: 'sold' | 'unsold';
  basePrice?: number;
  winningTeam?: string;
  finalPrice?: number;
  photoUrl?: string;
  photoPath?: string | null;
  bids?: BidHistoryEntry[];
  time: string;
  settledAt?: string;
  finalizedAt?: number;
}

export interface ActiveLotPlayer {
  id: string; // Database UUID
  name: string;
  role: PlayerRole;
  roleDetail?: string;
  pool: PlayerPool;
  dept?: string;
  photoUrl?: string;
  photoPath?: string | null;
  isCaptain?: boolean;
  isRetained?: boolean;
}

export interface ActiveLotDetails {
  id: string; // Lot UUID
  sessionId: string;
  lotNumber: number;
  poolAtDraw: 'Pool A' | 'Pool B' | 'Unsold Final';
  outcome: 'active' | 'sold' | 'unsold';
  basePrice: number;
  currentBid: number;
  leadingTeamId: string | null;
  leadingTeamName: string | null;
  drawnAt: string;
  player: ActiveLotPlayer | null;
  bids: BidHistoryEntry[];
}

export type ActiveAuctionPool =
  | 'Pool A'
  | 'Pool A Unsold'
  | 'Pool B'
  | 'Pool B Unsold'
  | 'Unsold';

export interface AuctionState {
  teams: Team[];
  players: Player[];
  captains: Player[];
  retainedPlayers: Player[];
  squadPlayers: Player[];
  history: AuctionHistoryItem[];
  activePool: ActiveAuctionPool;
  currentLotId: string | null;
  activeLot?: ActiveLotDetails | null;
  currentBid: number;
  leadingTeam: string | null;
  selectedBiddingTeam: string;
  poolABasePrice: number;
  poolBBasePrice: number;
  poolConfigs: DbPoolConfiguration[];
  unsoldQueue: string[]; // FIFO order of player IDs that became unsold
  currentLotBids: BidHistoryEntry[];
  isLiveAuctionStarted: boolean;
  activeSessionId?: string | null;
  isDatabaseLoaded?: boolean;
  dbError?: string | null;
}

export type AuctionAction =
  | { type: 'SELECT_BIDDING_TEAM'; payload: string }
  | {
      type: 'HYDRATE_DATABASE_STATE';
      payload: {
        sessionId: string | null;
        activePool: ActiveAuctionPool;
        isLiveAuctionStarted: boolean;
        teams: Team[];
        players: Player[];
        captains: Player[];
        retainedPlayers: Player[];
        squadPlayers: Player[];
        history: AuctionHistoryItem[];
        unsoldQueue: string[];
        poolConfigs: DbPoolConfiguration[];
        poolABasePrice: number;
        poolBBasePrice: number;
      };
    }
  | {
      type: 'SET_DATABASE_ERROR';
      payload: string | null;
    }
  | {
      type: 'SET_ACTIVE_LOT';
      payload: ActiveLotDetails | null;
    }
  | {
      type: 'APPLY_SESSION_STARTED';
      payload: {
        activePool: ActiveAuctionPool;
        isLiveAuctionStarted: boolean;
      };
    }
  | {
      type: 'APPLY_BID_RECORDED';
      payload: {
        lotId: string;
        currentBid: number;
        leadingTeamId: string;
        leadingTeamName: string | null;
        bid: BidHistoryEntry | null;
      };
    }
  | {
      type: 'APPLY_BID_UNDONE';
      payload: {
        lotId: string;
        undoneBidId: string | null;
        currentBid: number;
        leadingTeamId: string | null;
        leadingTeamName: string | null;
      };
    }
  | {
      type: 'APPLY_LOT_SOLD';
      payload: {
        lot: ActiveLotDetails;
        winningTeamId: string;
        winningTeamName: string;
        finalPrice: number;
        historyItem: AuctionHistoryItem;
      };
    }
  | {
      type: 'APPLY_LOT_UNSOLD';
      payload: {
        lot: ActiveLotDetails;
        historyItem: AuctionHistoryItem;
        addToUnsoldQueuePlayerId?: string | null;
      };
    };
