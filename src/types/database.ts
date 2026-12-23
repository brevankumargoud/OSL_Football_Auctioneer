export type PlayerRole = 'Forward' | 'Midfielder' | 'Defender' | 'Goalkeeper';
export type PlayerPool = 'Pool A' | 'Pool B';
export type SessionStatus = 'draft' | 'setup' | 'live' | 'paused' | 'completed';
export type SessionStage =
  | 'pool_a'
  | 'pool_a_unsold'
  | 'pool_b'
  | 'pool_b_unsold'
  | 'unsold_final'
  | 'concluded';
export type LotOutcome = 'pending' | 'active' | 'sold' | 'unsold' | 'cancelled';
export type SquadAcquisitionType = 'captain' | 'retained' | 'auction';
export type PurseTransactionType =
  | 'opening_balance'
  | 'player_purchase'
  | 'retention_allocation'
  | 'admin_adjustment'
  | 'penalty'
  | 'refund';

export interface DbTeam {
  id: string; // UUID
  name: string;
  short_code: string;
  captain_name: string;
  captain_role: PlayerRole;
  captain_photo_path?: string | null;
  logo_path?: string | null;
  is_active?: boolean;
  initial_purse: number;
  created_at: string;
  updated_at: string;
}

export interface DbAuctionSession {
  id: string; // UUID
  season_label: string;
  title: string;
  status: SessionStatus;
  active_stage: SessionStage;
  active_lot_id: string | null;
  is_live_started: boolean;
  initial_purse_per_team?: number;
  min_squad_size?: number;
  min_pool_a_players?: number | null;
  min_pool_b_players?: number;
  exact_pool_a_allocation?: boolean;
  created_at: string;
  updated_at: string;
}

export interface DbPoolConfiguration {
  id: string;
  session_id: string;
  pool_name: 'Pool A' | 'Pool B' | 'Unsold Final';
  base_price: number;
  min_bid_increment: number;
  created_at: string;
  updated_at: string;
}

export interface DbPlayer {
  id: string;
  name: string;
  role: PlayerRole;
  role_detail?: string | null;
  pool: PlayerPool;
  dept?: string | null;
  photo_url?: string | null;
  photo_path?: string | null;
  is_captain: boolean;
  is_retained: boolean;
  notes?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbAuctionLot {
  id: string;
  session_id: string;
  player_id: string;
  lot_number: number;
  pool_at_draw: 'Pool A' | 'Pool B' | 'Unsold Final';
  outcome: LotOutcome;
  base_price: number;
  current_bid: number;
  leading_team_id: string | null;
  final_price: number | null;
  winning_team_id: string | null;
  unsold_order: number | null;
  drawn_at: string;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields
  player?: DbPlayer;
  leading_team?: DbTeam;
  winning_team?: DbTeam;
}

export interface DbBid {
  id: string;
  lot_id: string;
  team_id: string;
  bid_sequence: number;
  bid_amount: number;
  placed_at: string;
  created_at: string;
  team?: DbTeam;
}

export interface DbTeamPurseBalance {
  team_id: string;
  team_name: string;
  short_code: string;
  captain_name: string;
  captain_role: PlayerRole;
  session_id: string;
  season_label: string;
  initial_purse: number;
  spent_purse: number;
  remaining_purse: number;
  squad_count: number;
  is_purse_valid: boolean;
  captain_photo_path?: string | null;
  logo_path?: string | null;
  is_active?: boolean;
}

export interface DbSquadMember {
  id: string;
  session_id: string;
  team_id: string;
  player_id: string;
  acquisition_type: SquadAcquisitionType;
  lot_id?: string | null;
  cost: number;
  assigned_at: string;
  player?: DbPlayer;
  team?: DbTeam;
}

export interface DbSquadMemberWithDetails extends Omit<DbSquadMember, 'team'> {
  player: DbPlayer;
  lot?: (DbAuctionLot & {
    bids?: (DbBid & { team?: { name: string } | null })[];
  }) | null;
  team?: {
    id: string;
    name: string;
    short_code: string;
    logo_path?: string | null;
  } | null;
}

export interface DbAuditEvent {
  id: string;
  session_id: string | null;
  event_type: string;
  actor_id: string | null;
  details: Record<string, any>;
  ip_address?: string | null;
  created_at: string;
}
