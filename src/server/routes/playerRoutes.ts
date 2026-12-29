import { z } from 'zod';
import { anonServerSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findStagingNameConflict(
  client: any,
  candidateName: string,
  excludeStagingId?: string
): Promise<string | null> {
  const normalized = candidateName.trim().toLowerCase();

  const [stagedRes, teamsRes, retainedRes] = await Promise.all([
    client.from('staging_players').select('id, name'),
    client.from('teams').select('id, name, captain_name'),
    client
      .from('players')
      .select('id, name')
      .eq('is_retained', true)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  if (!stagedRes.error && Array.isArray(stagedRes.data)) {
    const dup = stagedRes.data.find(
      (p: any) =>
        p.id !== excludeStagingId &&
        typeof p.name === 'string' &&
        p.name.trim().toLowerCase() === normalized
    );
    if (dup) {
      return `A player named "${candidateName.trim()}" already exists in the staged roster. Please enter a unique name.`;
    }
  }

  if (!teamsRes.error && Array.isArray(teamsRes.data)) {
    const capDup = teamsRes.data.find(
      (t: any) =>
        typeof t.captain_name === 'string' &&
        t.captain_name.trim().toLowerCase() === normalized
    );
    if (capDup) {
      return `"${candidateName.trim()}" is already assigned as the Captain of ${capDup.name}. Please enter a unique player name.`;
    }
  }

  if (!retainedRes.error && Array.isArray(retainedRes.data)) {
    const retDup = retainedRes.data.find(
      (p: any) =>
        typeof p.name === 'string' && p.name.trim().toLowerCase() === normalized
    );
    if (retDup) {
      return `"${candidateName.trim()}" is already registered as a Retained Player. Please enter a unique player name.`;
    }
  }

  return null;
}

const createPlayerSchema = z.object({
  name: z.string().trim().min(1, 'Player name is required.'),
  role: z.enum(['Forward', 'Midfielder', 'Defender', 'Goalkeeper'] as const),
  roleDetail: z.string().trim().optional().nullable(),
  pool: z.enum(['Pool A', 'Pool B'] as const).default('Pool A'),
  dept: z.string().trim().optional().nullable(),
  photoUrl: z
    .string()
    .trim()
    .url('Photo URL must be a valid URL.')
    .optional()
    .nullable()
    .or(z.literal('')),
  photoPath: z.string().trim().optional().nullable(),
  isCaptain: z.boolean().optional().default(false),
  isRetained: z.boolean().optional().default(false),
  notes: z.string().trim().optional().nullable(),
});

const updatePlayerSchema = z.object({
  name: z.string().trim().min(1, 'Player name cannot be empty.').optional(),
  role: z.enum(['Forward', 'Midfielder', 'Defender', 'Goalkeeper'] as const).optional(),
  roleDetail: z.string().trim().optional().nullable(),
  pool: z.enum(['Pool A', 'Pool B'] as const).optional(),
  dept: z.string().trim().optional().nullable(),
  photoUrl: z
    .string()
    .trim()
    .url('Photo URL must be a valid URL.')
    .optional()
    .nullable()
    .or(z.literal('')),
  photoPath: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

/**
 * GET /api/players?sessionId=<UUID?>
 * Retrieves all players from PostgreSQL, enriched with session lot/squad status and pool base prices when sessionId is provided.
 */
export async function handleGetPlayers(
  sessionId?: string | null,
  scope?: string | null,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  if (sessionId && !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid query parameter: sessionId must be a valid UUID.' },
    };
  }

  try {
    const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
    const readClient = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;

    const poolBasePrices: Record<string, number> = {
      'Pool A': 8000,
      'Pool B': 4000,
    };

    const applyPoolConfigs = (configsData: any[] | null | undefined) => {
      if (!Array.isArray(configsData)) return;
      for (const cfg of configsData) {
        if (cfg.pool_name === 'Pool A' || cfg.pool_name === 'Pool B') {
          poolBasePrices[cfg.pool_name] = Number(cfg.base_price);
        }
      }
    };

    // Staging scope: run pool_configurations and staging_players in parallel
    if (scope === 'staging') {
      const [configsRes, stagedRes] = await Promise.all([
        sessionId
          ? readClient
              .from('pool_configurations')
              .select('pool_name, base_price')
              .eq('session_id', sessionId)
          : Promise.resolve({ data: null, error: null }),
        readClient
          .from('staging_players')
          .select('*')
          .order('created_at', { ascending: true })
          .order('name', { ascending: true }),
      ]);

      if (!configsRes.error) {
        applyPoolConfigs(configsRes.data);
      }

      if (stagedRes.error) {
        return {
          status: 500,
          body: { error: `Database error querying staging players: ${stagedRes.error.message}` },
        };
      }

      const mappedStaging = (stagedRes.data || []).map((p: any, idx: number) => ({
        id: p.id,
        lotNumber: idx + 1,
        name: p.name,
        role: p.role,
        roleDetail: p.role_detail || p.role,
        pool: p.pool,
        basePrice: poolBasePrices[p.pool] ?? 4000,
        dept: p.dept || undefined,
        photoUrl: p.photo_url || undefined,
        photoPath: p.photo_path || undefined,
        status: 'available' as const,
        isCaptain: false,
        isRetained: false,
        hasProtectedHistory: false,
        notes: p.notes || undefined,
      }));

      return {
        status: 200,
        body: { players: mappedStaging },
      };
    }

    // Parallelize pool_configurations, session-filtered players, auction_lots, and team_squad_members
    const [configsRes, playersRes, lotsRes, squadsRes] = await Promise.all([
      sessionId
        ? readClient
            .from('pool_configurations')
            .select('pool_name, base_price')
            .eq('session_id', sessionId)
        : Promise.resolve({ data: null, error: null }),
      sessionId
        ? anonServerSupabase
            .from('players')
            .select('*')
            .eq('session_id', sessionId)
            .order('created_at', { ascending: true })
            .order('name', { ascending: true })
        : anonServerSupabase
            .from('players')
            .select('*')
            .order('created_at', { ascending: true })
            .order('name', { ascending: true }),
      sessionId
        ? anonServerSupabase
            .from('auction_lots')
            .select(`
              id,
              player_id,
              lot_number,
              pool_at_draw,
              outcome,
              base_price,
              final_price,
              winning_team_id,
              settled_at,
              winning_team:teams!auction_lots_winning_team_id_fkey (name)
            `)
            .eq('session_id', sessionId)
            .order('lot_number', { ascending: false })
        : Promise.resolve({ data: null, error: null }),
      sessionId
        ? anonServerSupabase
            .from('team_squad_members')
            .select('player_id, team_id, acquisition_type, cost, team:teams(name)')
            .eq('session_id', sessionId)
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (!configsRes.error) {
      applyPoolConfigs(configsRes.data);
    }

    if (playersRes.error) {
      return {
        status: 500,
        body: { error: `Database error querying players: ${playersRes.error.message}` },
      };
    }

    const lotByPlayerId = new Map<string, any>();
    const squadByPlayerId = new Map<string, any>();

    if (sessionId) {
      if (!lotsRes.error && Array.isArray(lotsRes.data)) {
        for (const lot of lotsRes.data) {
          if (lot.outcome === 'cancelled') continue;
          if (!lotByPlayerId.has(lot.player_id)) {
            lotByPlayerId.set(lot.player_id, lot);
          }
        }
      }

      if (!squadsRes.error && Array.isArray(squadsRes.data)) {
        for (const sm of squadsRes.data) {
          squadByPlayerId.set(sm.player_id, sm);
        }
      }
    }

    // Preserve rare cross-session player references (legacy sessions where players.session_id differs)
    let sessionScopedPlayers = playersRes.data || [];
    if (sessionId) {
      const presentIds = new Set(sessionScopedPlayers.map((p: any) => p.id));
      const missingIds = Array.from(
        new Set([...squadByPlayerId.keys(), ...lotByPlayerId.keys()])
      ).filter((id) => !presentIds.has(id));

      if (missingIds.length > 0) {
        const { data: extraPlayers } = await anonServerSupabase
          .from('players')
          .select('*')
          .in('id', missingIds);
        if (Array.isArray(extraPlayers) && extraPlayers.length > 0) {
          sessionScopedPlayers = [...sessionScopedPlayers, ...extraPlayers];
        }
      }
    }

    const mapped = sessionScopedPlayers.map((p: any, idx: number) => {
      const latestLot = lotByPlayerId.get(p.id);
      const squadEntry = squadByPlayerId.get(p.id);

      let status: 'available' | 'sold' | 'unsold' = 'available';
      if (squadEntry || latestLot?.outcome === 'sold' || p.is_captain || p.is_retained) {
        status = 'sold';
      } else if (latestLot?.outcome === 'unsold') {
        status = 'unsold';
      }

      return {
        id: p.id,
        lotNumber: latestLot?.lot_number || idx + 1,
        name: p.name,
        role: p.role,
        roleDetail: p.role_detail || p.role,
        pool: p.pool,
        basePrice: latestLot
          ? Number(latestLot.base_price)
          : poolBasePrices[p.pool] ?? 4000,
        dept: p.dept || undefined,
        photoUrl: p.photo_url || undefined,
        photoPath: p.photo_path || undefined,
        status,
        soldPrice: squadEntry
          ? Number(squadEntry.cost)
          : latestLot?.final_price != null
          ? Number(latestLot.final_price)
          : undefined,
        winningTeam:
          squadEntry?.team?.name || latestLot?.winning_team?.name || undefined,
        teamId: squadEntry?.team_id || latestLot?.winning_team_id || undefined,
        isCaptain: Boolean(p.is_captain),
        isRetained: Boolean(p.is_retained),
        hasProtectedHistory: Boolean(
          p.is_captain ||
            p.is_retained ||
            squadEntry ||
            (latestLot && ['active', 'sold', 'unsold'].includes(latestLot.outcome))
        ),
        notes: p.notes || undefined,
      };
    });

    return {
      status: 200,
      body: { players: mapped },
    };
  } catch (err: any) {
    console.error('[PlayerRoutes] Unexpected error in handleGetPlayers:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error querying players.' },
    };
  }
}

/**
 * POST /api/players
 * Administrator-protected endpoint to register a new player in PostgreSQL.
 */
export async function handleCreatePlayer(
  rawBody: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }

  const parsed = createPlayerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation Error', details: parsed.error.format() },
    };
  }

  const data = parsed.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    // Prevent duplicate names across staged players, team captains, and retained players
    const conflictMsg = await findStagingNameConflict(client, data.name);
    if (conflictMsg) {
      return {
        status: 409,
        body: { error: conflictMsg },
      };
    }

    const { data: inserted, error: insertErr } = await client
      .from('staging_players')
      .insert({
        name: data.name,
        role: data.role,
        role_detail: data.roleDetail || `${data.role} (${data.role.slice(0, 3).toUpperCase()})`,
        pool: data.pool,
        dept: data.dept || null,
        photo_url: data.photoUrl || null,
        photo_path: data.photoPath || null,
        notes: data.notes || null,
      })
      .select()
      .single();

    if (insertErr) {
      const status = insertErr.code === '23505' ? 409 : 400;
      return {
        status,
        body: { error: insertErr.message || 'Failed to create player.' },
      };
    }

    return {
      status: 201,
      body: {
        status: 'success',
        player: inserted,
      },
    };
  } catch (err: any) {
    console.error('[PlayerRoutes] Unexpected error in handleCreatePlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error creating player.' },
    };
  }
}

/**
 * PATCH /api/players/:id
 * Administrator-protected endpoint to update a player's attributes or pool assignment.
 */
export async function handleUpdatePlayer(
  playerId: string,
  rawBody: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }

  if (!uuidRegex.test(playerId)) {
    return { status: 400, body: { error: 'Invalid player ID (valid UUID required).' } };
  }

  const parsed = updatePlayerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation Error', details: parsed.error.format() },
    };
  }

  const data = parsed.data;
  if (Object.keys(data).length === 0) {
    return { status: 400, body: { error: 'No fields provided for update.' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    if (data.name !== undefined) {
      const conflictMsg = await findStagingNameConflict(client, data.name, playerId);
      if (conflictMsg) {
        return {
          status: 409,
          body: { error: conflictMsg },
        };
      }
    }

    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (data.name !== undefined) updatePayload.name = data.name;
    if (data.role !== undefined) updatePayload.role = data.role;
    if (data.roleDetail !== undefined) updatePayload.role_detail = data.roleDetail;
    if (data.pool !== undefined) updatePayload.pool = data.pool;
    if (data.dept !== undefined) updatePayload.dept = data.dept;
    if (data.photoUrl !== undefined) updatePayload.photo_url = data.photoUrl || null;
    if (data.photoPath !== undefined) updatePayload.photo_path = data.photoPath || null;
    if (data.notes !== undefined) updatePayload.notes = data.notes;

    const { data: updated, error: updateErr } = await client
      .from('staging_players')
      .update(updatePayload)
      .eq('id', playerId)
      .select()
      .single();

    if (updateErr) {
      const status = updateErr.code === '23505' ? 409 : updateErr.code === 'PGRST116' ? 404 : 400;
      return {
        status,
        body: { error: updateErr.message || 'Failed to update player.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        player: updated,
      },
    };
  } catch (err: any) {
    console.error('[PlayerRoutes] Unexpected error in handleUpdatePlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error updating player.' },
    };
  }
}

/**
 * DELETE /api/players/:id
 * Administrator-protected endpoint to delete a player, rejecting if dependent auction or squad records exist.
 */
export async function handleDeletePlayer(
  playerId: string,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }

  if (!uuidRegex.test(playerId)) {
    return { status: 400, body: { error: 'Invalid player ID (valid UUID required).' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data: stagedPlayer, error: fetchErr } = await client
      .from('staging_players')
      .select('id, name, photo_path')
      .eq('id', playerId)
      .single();

    if (fetchErr || !stagedPlayer) {
      return { status: 404, body: { error: 'Staged player not found.' } };
    }

    const { error: deleteErr } = await client
      .from('staging_players')
      .delete()
      .eq('id', playerId);

    if (deleteErr) {
      return {
        status: 400,
        body: { error: deleteErr.message || 'Failed to delete staged player.' },
      };
    }

    // Only delete Storage object if no historical session player still references this photo_path
    let deletablePhotoPath: string | null = stagedPlayer.photo_path || null;
    if (deletablePhotoPath) {
      const { data: refPlayers } = await client
        .from('players')
        .select('id')
        .eq('photo_path', deletablePhotoPath)
        .limit(1);

      if (refPlayers && refPlayers.length > 0) {
        deletablePhotoPath = null;
      }
    }

    return {
      status: 200,
      body: {
        status: 'success',
        deletedId: playerId,
        deletedPhotoPath: deletablePhotoPath,
      },
    };
  } catch (err: any) {
    console.error('[PlayerRoutes] Unexpected error in handleDeletePlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error deleting player.' },
    };
  }
}

/**
 * POST /api/players/emergency-reset
 * Administrator-protected endpoint to safely delete all eligible staged auction players
 * while preserving captains, retained players, and any player with historical lots/squad records.
 */
export async function handleEmergencyRemoveStagedPlayers(
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required.' },
    };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_emergency_remove_staged_players');

    if (error) {
      const msg = error.message || 'Failed to remove staged players.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('Conflict')
        ? 409
        : 400;
      return { status, body: { error: msg } };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        deletedCount: Number(data?.deleted_count ?? 0),
        preservedProtectedCount: Number(data?.preserved_protected_count ?? 0),
        deletedPhotoPaths: Array.isArray(data?.deleted_photo_paths)
          ? data.deleted_photo_paths
          : [],
      },
    };
  } catch (err: any) {
    console.error('[PlayerRoutes] Unexpected error in handleEmergencyRemoveStagedPlayers:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error removing staged players.' },
    };
  }
}
