import { z } from 'zod';
import { serverSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  sessionId?: string | null
): Promise<{ status: number; body: any }> {
  if (sessionId && !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid query parameter: sessionId must be a valid UUID.' },
    };
  }

  try {
    const { data: players, error: playersErr } = await serverSupabase
      .from('players')
      .select('*')
      .order('created_at', { ascending: true })
      .order('name', { ascending: true });

    if (playersErr) {
      return {
        status: 500,
        body: { error: `Database error querying players: ${playersErr.message}` },
      };
    }

    const poolBasePrices: Record<string, number> = {
      'Pool A': 8000,
      'Pool B': 4000,
    };

    const lotByPlayerId = new Map<string, any>();
    const squadByPlayerId = new Map<string, any>();

    if (sessionId) {
      const [configsRes, lotsRes, squadsRes] = await Promise.all([
        serverSupabase
          .from('pool_configurations')
          .select('pool_name, base_price')
          .eq('session_id', sessionId),
        serverSupabase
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
          .order('lot_number', { ascending: false }),
        serverSupabase
          .from('team_squad_members')
          .select('player_id, team_id, acquisition_type, cost, team:teams(name)')
          .eq('session_id', sessionId),
      ]);

      if (!configsRes.error && Array.isArray(configsRes.data)) {
        for (const cfg of configsRes.data) {
          if (cfg.pool_name === 'Pool A' || cfg.pool_name === 'Pool B') {
            poolBasePrices[cfg.pool_name] = Number(cfg.base_price);
          }
        }
      }

      if (!lotsRes.error && Array.isArray(lotsRes.data)) {
        for (const lot of lotsRes.data) {
          // Keep the latest lot per player (ordered by lot_number DESC)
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

    const mapped = (players || []).map((p: any, idx: number) => {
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
    // Check case-insensitive trimmed duplicate name
    const { data: existing } = await client
      .from('players')
      .select('id, name')
      .ilike('name', data.name)
      .limit(1);

    if (existing && existing.length > 0 && existing[0].name.trim().toLowerCase() === data.name.toLowerCase()) {
      return {
        status: 409,
        body: { error: `A player named "${data.name}" already exists in the catalog.` },
      };
    }

    const { data: inserted, error: insertErr } = await client
      .from('players')
      .insert({
        name: data.name,
        role: data.role,
        role_detail: data.roleDetail || `${data.role} (${data.role.slice(0, 3).toUpperCase()})`,
        pool: data.pool,
        dept: data.dept || null,
        photo_url: data.photoUrl || null,
        photo_path: data.photoPath || null,
        is_captain: data.isCaptain ?? false,
        is_retained: data.isRetained ?? false,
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
    // Reject pool changes if player is currently on the active auction block
    if (data.pool) {
      const { data: activeLots } = await client
        .from('auction_lots')
        .select('id')
        .eq('player_id', playerId)
        .eq('outcome', 'active')
        .limit(1);

      if (activeLots && activeLots.length > 0) {
        return {
          status: 409,
          body: { error: 'Cannot change pool while this player is currently on the active auction block.' },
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
      .from('players')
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
    const { data: player, error: fetchErr } = await client
      .from('players')
      .select('id, name, is_captain, is_retained')
      .eq('id', playerId)
      .single();

    if (fetchErr || !player) {
      return { status: 404, body: { error: 'Player not found.' } };
    }

    if (player.is_captain || player.is_retained) {
      return {
        status: 409,
        body: {
          error: `Cannot delete "${player.name}": Captains and retained players are protected franchise assets.`,
        },
      };
    }

    const [lotsRes, squadRes] = await Promise.all([
      client.from('auction_lots').select('id').eq('player_id', playerId).limit(1),
      client.from('team_squad_members').select('id').eq('player_id', playerId).limit(1),
    ]);

    if (lotsRes.data && lotsRes.data.length > 0) {
      return {
        status: 409,
        body: {
          error: `Cannot delete "${player.name}": Player has existing auction lot history.`,
        },
      };
    }

    if (squadRes.data && squadRes.data.length > 0) {
      return {
        status: 409,
        body: {
          error: `Cannot delete "${player.name}": Player is already assigned to a team squad.`,
        },
      };
    }

    const { error: deleteErr } = await client.from('players').delete().eq('id', playerId);

    if (deleteErr) {
      return {
        status: 400,
        body: { error: deleteErr.message || 'Failed to delete player.' },
      };
    }

    return {
      status: 200,
      body: { status: 'success', deletedId: playerId },
    };
  } catch (err: any) {
    console.error('[PlayerRoutes] Unexpected error in handleDeletePlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error deleting player.' },
    };
  }
}
