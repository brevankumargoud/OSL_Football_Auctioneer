import { authService } from './supabaseClient';
import { resolvePlayerPhotoUrl } from './storageService';
import {
  PlayerRole,
  PlayerPool,
  Player,
  BidHistoryEntry,
  AuctionHistoryItem,
} from '../types';
import {
  DbPoolConfiguration,
  DbAuctionSession,
  SessionStage,
} from '../types/database';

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

export const auctionService = {
  /**
   * Retrieves the consolidated auction bootstrap payload in a single HTTP request.
   */
  async getBootstrap(): Promise<any> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const session = await authService.getSession();
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }

    const res = await fetch('/api/bootstrap', {
      method: 'GET',
      headers,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to load auction bootstrap state: HTTP ${res.status}`);
    }

    return await res.json();
  },

  /**
   * Retrieves the currently active lot from the backend API.
   * Scoped to the specified auction session ID.
   * Returns null if no lot is currently on the auction block.
   */
  async getActiveLot(sessionId: string): Promise<ActiveLotDetails | null> {
    if (!sessionId) {
      throw new Error('sessionId is required to query active lot.');
    }

    const res = await fetch(`/api/lots/active?sessionId=${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to fetch active lot: HTTP ${res.status}`);
    }

    const data = await res.json();
    return data.lot as ActiveLotDetails | null;
  },

  /**
   * Triggers the atomic random player draw for the specified auction session.
   * Requires an authenticated administrator token.
   */
  async drawNextPlayer(sessionId: string): Promise<{ lot: ActiveLotDetails; session?: DbAuctionSession | null }> {
    if (!sessionId) {
      throw new Error('sessionId is required to execute player draw.');
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const session = await authService.getSession();
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    } else {
      throw new Error('Authentication required to draw players. Please sign in as an administrator.');
    }

    const res = await fetch('/api/lots/draw', {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to draw next player: HTTP ${res.status}`);
    }

    const data = await res.json();
    if (!data.lot) {
      throw new Error('Backend response did not include a valid active lot object.');
    }

    return {
      lot: data.lot as ActiveLotDetails,
      session: (data.session as DbAuctionSession) || null,
    };
  },

  /**
   * Finalizes the active lot as SOLD to the winning team at the accepted price.
   * Scoped to the backend API POST /api/lots/:id/sold.
   */
  async markLotSold(
    lotId: string,
    winningTeamId: string,
    finalPrice: number
  ): Promise<{ status: string; result: any }> {
    if (!lotId) throw new Error('lotId is required to settle lot as sold.');
    if (!winningTeamId) throw new Error('winningTeamId is required.');
    if (!finalPrice || finalPrice <= 0) throw new Error('Valid finalPrice is required.');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const session = await authService.getSession();
    const token = session?.access_token || (session as any)?.accessToken;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    } else {
      throw new Error('Administrator authentication required to settle lots.');
    }

    const res = await fetch(`/api/lots/${encodeURIComponent(lotId)}/sold`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ winningTeamId, finalPrice }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to mark lot sold: HTTP ${res.status}`);
    }

    return await res.json();
  },


  /**
   * Marks the active lot as UNSOLD and sequentially queues it into the unsold pool.
   * Scoped to the backend API POST /api/lots/:id/unsold.
   */
  async markLotUnsold(lotId: string): Promise<{ status: string; result: any }> {
    if (!lotId) throw new Error('lotId is required to mark lot unsold.');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const session = await authService.getSession();
    const token = session?.access_token || (session as any)?.accessToken;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    } else {
      throw new Error('Administrator authentication required to settle lots.');
    }

    const res = await fetch(`/api/lots/${encodeURIComponent(lotId)}/unsold`, {
      method: 'POST',
      headers,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to mark lot unsold: HTTP ${res.status}`);
    }

    return await res.json();
  },


  /**
   * Records a validated bid on the active lot via backend API POST /api/lots/:id/bid.
   */
  async recordBid(
    lotId: string,
    teamId: string,
    amount: number
  ): Promise<{
    status: string;
    result: any;
    bid?: BidHistoryEntry | null;
    activeLotUpdate?: {
      lotId: string;
      currentBid: number;
      leadingTeamId: string;
      leadingTeamName: string | null;
    };
  }> {
    if (!lotId) throw new Error('lotId is required to record bid.');
    if (!teamId) throw new Error('teamId is required.');
    if (!amount || amount <= 0) throw new Error('Valid bid amount is required.');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const session = await authService.getSession();
    const token = session?.access_token || (session as any)?.accessToken;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    } else {
      throw new Error('Administrator authentication required to record bids.');
    }

    const res = await fetch(`/api/lots/${encodeURIComponent(lotId)}/bid`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ teamId, amount }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to record bid: HTTP ${res.status}`);
    }

    return await res.json();
  },

  /**
   * Atomically reverses the most recently recorded bid on the active lot via POST /api/lots/:id/undo-bid.
   */
  async undoLastBid(lotId: string): Promise<{
    status: string;
    result: any;
    activeLotUpdate?: {
      lotId: string;
      undoneBidId: string | null;
      currentBid: number;
      leadingTeamId: string | null;
      leadingTeamName: string | null;
    };
  }> {
    if (!lotId) throw new Error('lotId is required to undo last bid.');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const session = await authService.getSession();
    const token = session?.access_token || (session as any)?.accessToken;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    } else {
      throw new Error('Administrator authentication required to undo bids.');
    }

    const res = await fetch(`/api/lots/${encodeURIComponent(lotId)}/undo-bid`, {
      method: 'POST',
      headers,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to undo last bid: HTTP ${res.status}`);
    }

    return await res.json();
  },


  /**
   * Retrieves settled auction history and the authoritative FIFO unsold queue.
   */
  async getLotHistory(sessionId: string): Promise<{
    history: AuctionHistoryItem[];
    unsoldQueue: string[];
    poolAUnsoldQueue: string[];
    poolBUnsoldQueue: string[];
  }> {
    if (!sessionId) throw new Error('sessionId is required to query lot history.');
    const res = await fetch(`/api/lots/history?sessionId=${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to fetch lot history: HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawHistory = (data.history || []) as AuctionHistoryItem[];
    const history = rawHistory.map((item) => ({
      ...item,
      photoUrl: resolvePlayerPhotoUrl(item.photoPath, item.photoUrl) || undefined,
    }));
    return {
      history,
      unsoldQueue: (data.unsoldQueue || []) as string[],
      poolAUnsoldQueue: (data.poolAUnsoldQueue || []) as string[],
      poolBUnsoldQueue: (data.poolBUnsoldQueue || []) as string[],
    };
  },

  /**
   * Retrieves all players from PostgreSQL enriched with session lot/squad status.
   */
  async getPlayers(sessionId?: string): Promise<Player[]> {
    const url = sessionId
      ? `/api/players?sessionId=${encodeURIComponent(sessionId)}`
      : '/api/players';
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to fetch players: HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawPlayers = (data.players || []) as Player[];
    return rawPlayers.map((p) => ({
      ...p,
      photoUrl: resolvePlayerPhotoUrl(p.photoPath, p.photoUrl) || undefined,
    }));
  },

  /**
   * Retrieves reusable Auction Setup staging players from public.staging_players.
   */
  async getStagingPlayers(sessionId?: string): Promise<Player[]> {
    const params = new URLSearchParams({ scope: 'staging' });
    if (sessionId) params.set('sessionId', sessionId);

    const authSession = await authService.getSession();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authSession?.access_token) {
      headers.Authorization = `Bearer ${authSession.access_token}`;
    }

    const res = await fetch(`/api/players?${params.toString()}`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to fetch staged players: HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawPlayers = (data.players || []) as Player[];
    return rawPlayers.map((p) => ({
      ...p,
      photoUrl: resolvePlayerPhotoUrl(p.photoPath, p.photoUrl) || undefined,
    }));
  },

  async createPlayer(payload: {
    name: string;
    role: PlayerRole;
    pool: PlayerPool;
    roleDetail?: string;
    dept?: string;
    photoUrl?: string | null;
    photoPath?: string | null;
  }): Promise<any> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/players', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to create player: HTTP ${res.status}`);
    }
    return await res.json();
  },


  async updatePlayer(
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
  ): Promise<any> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/players/${encodeURIComponent(playerId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to update player: HTTP ${res.status}`);
    }
    return await res.json();
  },


  async deletePlayer(playerId: string): Promise<any> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/players/${encodeURIComponent(playerId)}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to delete player: HTTP ${res.status}`);
    }
    return await res.json();
  },


  async getPoolConfigurations(sessionId: string): Promise<DbPoolConfiguration[]> {
    if (!sessionId) throw new Error('sessionId is required to query pool configurations.');
    const res = await fetch(
      `/api/pool-configurations?sessionId=${encodeURIComponent(sessionId)}`,
      {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      }
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to fetch pool configurations: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.configurations || []) as DbPoolConfiguration[];
  },

  async updatePoolConfigurations(
    sessionId: string,
    configurations: Array<{
      poolName: 'Pool A' | 'Pool B' | 'Unsold Final';
      basePrice: number;
      minBidIncrement: number;
    }>
  ): Promise<DbPoolConfiguration[]> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/pool-configurations', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ sessionId, configurations }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to update pool configurations: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.configurations || []) as DbPoolConfiguration[];
  },

  async startSession(sessionId: string): Promise<DbAuctionSession | null> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to start auction session: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },


  async pauseSession(sessionId: string): Promise<DbAuctionSession | null> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/pause`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to pause auction session: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },


  async resumeSession(sessionId: string): Promise<DbAuctionSession | null> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to resume auction session: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },


  async transitionStage(
    sessionId: string,
    nextStage: SessionStage
  ): Promise<DbAuctionSession | null> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/transition`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ nextStage }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to transition auction stage: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },


  async getSetupSettings(): Promise<{
    initialPursePerTeam: number;
    minSquadSize: number;
    minPoolAPlayers: number | null;
    minPoolBPlayers: number;
    exactPoolAAllocation?: boolean;
  }> {
    const res = await fetch('/api/setup/settings', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to fetch setup settings: HTTP ${res.status}`);
    }
    return (await res.json()) as {
      initialPursePerTeam: number;
      minSquadSize: number;
      minPoolAPlayers: number | null;
      minPoolBPlayers: number;
      exactPoolAAllocation?: boolean;
    };
  },


  async updateSetupSettings(
    initialPursePerTeam: number
  ): Promise<{ initialPursePerTeam: number }> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/setup/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ initialPursePerTeam }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `Failed to update initial purse per team: HTTP ${res.status}`
      );
    }
    return (await res.json()) as { initialPursePerTeam: number };
  },

  async updateSquadComposition(
    sessionId: string,
    payload: {
      minSquadSize: number;
      minPoolAPlayers: number | null;
      minPoolBPlayers: number;
      exactPoolAAllocation?: boolean;
    }
  ): Promise<DbAuctionSession | null> {
    if (!sessionId) throw new Error('sessionId is required to update squad composition.');
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/squad-composition`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `Failed to update squad composition settings: HTTP ${res.status}`
      );
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },

  async updateSetupSquadComposition(payload: {
    minSquadSize: number;
    minPoolAPlayers: number | null;
    minPoolBPlayers: number;
    exactPoolAAllocation?: boolean;
  }): Promise<{
    minSquadSize: number;
    minPoolAPlayers: number | null;
    minPoolBPlayers: number;
    exactPoolAAllocation?: boolean;
  }> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/setup/squad-composition', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `Failed to save setup squad composition settings: HTTP ${res.status}`
      );
    }
    const data = await res.json();
    return data.squadComposition as {
      minSquadSize: number;
      minPoolAPlayers: number | null;
      minPoolBPlayers: number;
      exactPoolAAllocation?: boolean;
    };
  },



  async addRetainedPlayer(
    teamId: string,
    payload: {
      sessionId: string;
      name: string;
      role: PlayerRole;
      photoPath?: string | null;
      playerId?: string | null;
    }
  ): Promise<any> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/teams/${encodeURIComponent(teamId)}/retained`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to add retained player: HTTP ${res.status}`);
    }
    return await res.json();
  },


  async removeRetainedPlayer(
    teamId: string,
    playerId: string,
    sessionId: string
  ): Promise<any> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(
      `/api/teams/${encodeURIComponent(teamId)}/retained/${encodeURIComponent(
        playerId
      )}?sessionId=${encodeURIComponent(sessionId)}`,
      {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      }
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `Failed to remove retained player: HTTP ${res.status}`
      );
    }
    return await res.json();
  },


  async stopSession(sessionId: string): Promise<DbAuctionSession | null> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Failed to stop auction session: HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },


  async createAndStartNewSession(payload?: {
    title?: string;
    seasonLabel?: string;
  }): Promise<DbAuctionSession | null> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/sessions/new', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload || {}),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `Failed to create and start new auction session: HTTP ${res.status}`
      );
    }
    const data = await res.json();
    return (data.session as DbAuctionSession) || null;
  },


  async emergencyRemoveStagedPlayers(): Promise<{
    deletedCount: number;
    preservedProtectedCount: number;
    deletedPhotoPaths: string[];
  }> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/players/emergency-reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `Failed to remove staged players: HTTP ${res.status}`
      );
    }
    return await res.json();
  },


  async resetEntireAuctionData(): Promise<{
    freshSessionId: string;
    teamsResetCount: number;
    deletedPhotoCount: number;
    storageCleanupComplete: boolean;
  }> {
    const session = await authService.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Administrator authentication required.');

    const res = await fetch('/api/sessions/reset-all', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.storageCleanupComplete === false) {
      throw new Error(
        body.error || `Failed to reset entire auction data: HTTP ${res.status}`
      );
    }
    return body;
  },
};
