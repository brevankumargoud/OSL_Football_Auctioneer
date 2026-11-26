import { authService } from './supabaseClient';
import { resolvePlayerPhotoUrl } from './storageService';
import { PlayerRole, Team, Player, BidHistoryEntry } from '../types';
import {
  DbAuctionSession,
  DbTeamPurseBalance,
  DbSquadMemberWithDetails,
} from '../types/database';

export interface UpdateTeamParams {
  teamId: string;
  name: string;
  captainName: string;
  captainRole: PlayerRole;
  accessToken?: string;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

/**
 * Builds request headers including the user's active session access token if available.
 */
async function getAuthHeaders(explicitToken?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const token = explicitToken || (await authService.getSession())?.access_token;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return headers;
}

/**
 * Maps a row from team_purse_balances view into the frontend Team model.
 */
export function mapBalanceToTeam(balance: DbTeamPurseBalance): Team {
  return {
    id: balance.team_id,
    name: balance.team_name,
    shortCode: balance.short_code,
    captainName: balance.captain_name,
    captainRole: balance.captain_role,
    initialPurse: Number(balance.initial_purse),
    spentPurse: Number(balance.spent_purse),
    remainingPurse: Number(balance.remaining_purse),
    squadCount: Number(balance.squad_count),
  };
}

/**
 * Maps a team_squad_members joined row into the frontend Player model.
 */
export function mapSquadMemberToPlayer(sm: DbSquadMemberWithDetails): Player {
  const p = sm.player;
  const lot = sm.lot;

  // Extract authentic bid history if available from the database
  const bidHistory: BidHistoryEntry[] = [];
  if (lot && Array.isArray(lot.bids) && lot.bids.length > 0) {
    const sortedBids = [...lot.bids].sort(
      (a, b) => (a.bid_sequence || 0) - (b.bid_sequence || 0)
    );
    for (const b of sortedBids) {
      bidHistory.push({
        id: b.id,
        bidAmount: Number(b.bid_amount),
        teamName: b.team?.name || 'Unknown Franchise',
        timestamp: b.placed_at ? new Date(b.placed_at).toLocaleTimeString() : '',
      });
    }
  }

  return {
    id: p.id,
    lotNumber: lot?.lot_number || 0,
    name: p.name,
    role: p.role,
    roleDetail: p.role_detail || undefined,
    pool: p.pool || 'Pool A',
    basePrice: lot ? Number(lot.base_price) : 0,
    dept: p.dept || undefined,
    photoUrl: resolvePlayerPhotoUrl(p.photo_path, p.photo_url) || undefined,
    photoPath: p.photo_path || undefined,
    status: 'sold',
    soldPrice: Number(sm.cost || 0),
    winningTeam: sm.team?.name || '',
    teamId: sm.team_id,
    soldTime: sm.assigned_at ? new Date(sm.assigned_at).toLocaleTimeString() : undefined,
    isCaptain: sm.acquisition_type === 'captain' || Boolean(p.is_captain),
    isRetained: sm.acquisition_type === 'retained' || Boolean(p.is_retained),
    bidHistory,
  };
}

/**
 * Team and Squad API Client.
 * All operations communicate strictly via the OSL Backend API.
 */
export const teamService = {
  /**
   * Retrieves the active auction session via the OSL Backend API.
   * Endpoint: GET /api/sessions/active
   */
  async getActiveSession(): Promise<DbAuctionSession | null> {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`${API_BASE_URL}/api/sessions/active`, { headers });

      if (res.status === 404) {
        return null;
      }

      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        throw new Error(errorBody.error || `Failed to fetch active session (HTTP ${res.status})`);
      }

      const data = await res.json();
      return (data.session as DbAuctionSession) || null;
    } catch (err: any) {
      console.error('[teamService.getActiveSession] Error:', err);
      throw err;
    }
  },

  /**
   * Retrieves team purse balances via the OSL Backend API.
   * Endpoint: GET /api/teams/balances?sessionId=<UUID>
   */
  async getTeamPurseBalances(sessionId: string): Promise<DbTeamPurseBalance[]> {
    if (!sessionId) {
      throw new Error('sessionId is required to query team purse balances.');
    }

    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `${API_BASE_URL}/api/teams/balances?sessionId=${encodeURIComponent(sessionId)}`,
        { headers }
      );

      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        throw new Error(errorBody.error || `Failed to fetch team purse balances (HTTP ${res.status})`);
      }

      const data = await res.json();
      return (data.balances || []) as DbTeamPurseBalance[];
    } catch (err: any) {
      console.error('[teamService.getTeamPurseBalances] Error:', err);
      throw err;
    }
  },

  /**
   * Retrieves squad members via the OSL Backend API.
   * Endpoint: GET /api/teams/squads?sessionId=<UUID>&teamId=<UUID>
   */
  async getSquadMembers(
    sessionId: string,
    teamId?: string
  ): Promise<DbSquadMemberWithDetails[]> {
    if (!sessionId) {
      throw new Error('sessionId is required to query squad members.');
    }

    try {
      const headers = await getAuthHeaders();
      const url = teamId
        ? `${API_BASE_URL}/api/teams/squads?sessionId=${encodeURIComponent(sessionId)}&teamId=${encodeURIComponent(teamId)}`
        : `${API_BASE_URL}/api/teams/squads?sessionId=${encodeURIComponent(sessionId)}`;

      const res = await fetch(url, { headers });

      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        throw new Error(errorBody.error || `Failed to fetch squad members (HTTP ${res.status})`);
      }

      const data = await res.json();
      return (data.squads || []) as DbSquadMemberWithDetails[];
    } catch (err: any) {
      console.error('[teamService.getSquadMembers] Error:', err);
      throw err;
    }
  },

  /**
   * Updates team franchise information via the OSL Backend API.
   * Endpoint: PATCH /api/teams/:id
   */
  async updateTeamInDatabase(
    params: UpdateTeamParams
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const headers = await getAuthHeaders(params.accessToken);
      const res = await fetch(
        `${API_BASE_URL}/api/teams/${encodeURIComponent(params.teamId)}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            name: params.name,
            captainName: params.captainName,
            captainRole: params.captainRole,
          }),
        }
      );

      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        return {
          success: false,
          error: errorBody.error || `Backend update failed with status ${res.status}`,
        };
      }

      return { success: true };
    } catch (err: any) {
      console.error('[teamService.updateTeamInDatabase] Error:', err);
      return { success: false, error: err.message || 'Network error reaching backend API.' };
    }
  },
};
