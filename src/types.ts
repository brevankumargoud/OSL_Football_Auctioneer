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
  status: PlayerStatus;
  soldPrice?: number;
  winningTeam?: string;
  soldTime?: string;
  isCaptain?: boolean;
  isRetained?: boolean;
  bidHistory?: BidHistoryEntry[];
}

export interface Team {
  id: string;
  name: string;
  shortCode: string;
  captainName: string;
  captainRole: PlayerRole;
  initialPurse: number;
  spentPurse: number;
  remainingPurse: number;
  squadCount: number;
}

export interface AuctionHistoryItem {
  id: string;
  lotNumber: number;
  playerName: string;
  role: string;
  pool: string;
  outcome: 'sold' | 'unsold';
  winningTeam?: string;
  finalPrice?: number;
  time: string;
}

export type ActiveAuctionPool = 'Pool A' | 'Pool B' | 'Unsold';

export interface AuctionState {
  teams: Team[];
  players: Player[];
  history: AuctionHistoryItem[];
  activePool: ActiveAuctionPool;
  currentLotId: string | null;
  currentBid: number;
  leadingTeam: string | null;
  selectedBiddingTeam: string;
  poolABasePrice: number;
  poolBBasePrice: number;
  unsoldQueue: string[]; // FIFO order of player IDs that became unsold
  currentLotBids: BidHistoryEntry[];
  isLiveAuctionStarted: boolean;
}

export type AuctionAction =
  | { type: 'SELECT_BIDDING_TEAM'; payload: string }
  | { type: 'RECORD_BID'; payload: { amount: number; team: string } }
  | { type: 'MARK_SOLD'; payload: { team: string; amount: number } }
  | { type: 'MARK_UNSOLD' }
  | { type: 'DRAW_NEXT_PLAYER' }
  | { type: 'PROCEED_TO_POOL_B' }
  | { type: 'START_UNSOLD_AUCTION' }
  | { type: 'UPDATE_POOL_PRICE'; payload: { pool: 'Pool A' | 'Pool B'; price: number } }
  | { type: 'UPDATE_PLAYER_POOL'; payload: { playerId: string; pool: PlayerPool } }
  | { type: 'ADD_PLAYER'; payload: Omit<Player, 'id' | 'status'> }
  | { type: 'REMOVE_PLAYER'; payload: string }
  | { type: 'START_AUCTION' }
  | { type: 'RESET_AUCTION' };
