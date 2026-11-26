import { z } from 'zod';
import { serverSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';
import type {
  DbTeam,
  DbTeamPurseBalance,
  DbSquadMemberWithDetails,
} from '../../types/database.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const updateTeamSchema = z.object({
  name: z.string().trim().min(1, 'Team name cannot be empty.'),
  captainName: z.string().trim().min(1, 'Captain name cannot be empty.'),
  captainRole: z.enum(['Forward', 'Midfielder', 'Defender', 'Goalkeeper'] as const, {
    message: 'Captain role must be Forward, Midfielder, Defender, or Goalkeeper.',
  }),
});

const addRetainedPlayerSchema = z.object({
  sessionId: z.string().regex(uuidRegex, 'Valid sessionId UUID is required.'),
  name: z.string().trim().min(1, 'Retained player name is required.'),
  role: z.enum(['Forward', 'Midfielder', 'Defender', 'Goalkeeper'] as const, {
    message: 'Role must be Forward, Midfielder, Defender, or Goalkeeper.',
  }),
  photoPath: z.string().trim().optional().nullable(),
  playerId: z.string().regex(uuidRegex, 'playerId must be a valid UUID.').optional().nullable(),
});

/**
 * GET /api/teams/balances?sessionId=<UUID>
 * Retrieves authoritative team purse balances from the team_purse_balances PostgreSQL view.
 */
export async function handleGetTeamPurseBalances(
  sessionId?: string | null
): Promise<{ status: number; body: any }> {
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required query parameter: sessionId (valid UUID required).' },
    };
  }

  try {
    const { data: balances, error } = await serverSupabase
      .from('team_purse_balances')
      .select('*')
      .eq('session_id', sessionId)
      .order('team_name', { ascending: true });

    if (error) {
      console.error('[TeamRoutes] Error querying team_purse_balances:', error);
      return {
        status: 500,
        body: { error: `Database error querying purse balances: ${error.message}` },
      };
    }

    return {
      status: 200,
      body: { balances: (balances || []) as DbTeamPurseBalance[] },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleGetTeamPurseBalances:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error querying team purse balances.' },
    };
  }
}

/**
 * GET /api/teams/squads?sessionId=<UUID>&teamId=<UUID?>
 * Retrieves squad members joining player attributes, lot outcome, and authentic bid histories.
 */
export async function handleGetSquadMembers(
  sessionId?: string | null,
  teamId?: string | null
): Promise<{ status: number; body: any }> {
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required query parameter: sessionId (valid UUID required).' },
    };
  }

  if (teamId && !uuidRegex.test(teamId)) {
    return {
      status: 400,
      body: { error: 'Invalid query parameter: teamId must be a valid UUID.' },
    };
  }

  try {
    let query = serverSupabase
      .from('team_squad_members')
      .select(`
        id,
        session_id,
        team_id,
        player_id,
        acquisition_type,
        cost,
        assigned_at,
        player:players (
          id,
          name,
          role,
          role_detail,
          pool,
          dept,
          photo_url,
          photo_path,
          is_captain,
          is_retained,
          notes
        ),
        lot:auction_lots (
          id,
          lot_number,
          pool_at_draw,
          outcome,
          base_price,
          current_bid,
          final_price,
          winning_team_id,
          settled_at,
          bids (
            id,
            bid_sequence,
            bid_amount,
            placed_at,
            team:teams (
              name
            )
          )
        ),
        team:teams (
          id,
          name,
          short_code
        )
      `)
      .eq('session_id', sessionId)
      .order('assigned_at', { ascending: true });

    if (teamId) {
      query = query.eq('team_id', teamId);
    }

    const { data: squads, error } = await query;

    if (error) {
      console.error('[TeamRoutes] Error querying team_squad_members:', error);
      return {
        status: 500,
        body: { error: `Database error querying squad members: ${error.message}` },
      };
    }

    return {
      status: 200,
      body: { squads: (squads || []) as unknown as DbSquadMemberWithDetails[] },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleGetSquadMembers:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error querying squad members.' },
    };
  }
}

/**
 * GET /api/teams
 * Retrieves all registered franchise teams.
 */
export async function handleGetTeams(): Promise<{ status: number; body: any }> {
  try {
    const { data: teams, error } = await serverSupabase
      .from('teams')
      .select('*')
      .order('name', { ascending: true });

    if (error) {
      return {
        status: 500,
        body: { error: `Database error querying teams: ${error.message}` },
      };
    }

    return {
      status: 200,
      body: { teams: (teams || []) as DbTeam[] },
    };
  } catch (err: any) {
    return {
      status: 500,
      body: { error: err.message || 'Internal server error querying teams.' },
    };
  }
}

/**
 * PATCH /api/teams/:id
 * Administrator-protected endpoint to update team franchise information.
 */
export async function handleUpdateTeam(
  teamId: string,
  rawBody: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  // 1. Authoritative admin verification
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return {
      status: 401,
      body: { error: 'Unauthorized: Authentication required.' },
    };
  }

  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to modify franchise information.' },
    };
  }

  // 2. Validate input schema
  const parseResult = updateTeamSchema.safeParse(rawBody);
  if (!parseResult.success) {
    return {
      status: 400,
      body: {
        error: 'Validation Error',
        details: parseResult.error.format(),
      },
    };
  }

  const { name, captainName, captainRole } = parseResult.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const normalizedCaptain = captainName.trim().toLowerCase();
    const [otherTeamsRes, stagedRes] = await Promise.all([
      client.from('teams').select('id, name, captain_name'),
      client.from('staging_players').select('id, name'),
    ]);

    if (!otherTeamsRes.error && Array.isArray(otherTeamsRes.data)) {
      const dupCap = otherTeamsRes.data.find(
        (t: any) =>
          t.id !== teamId &&
          typeof t.captain_name === 'string' &&
          t.captain_name.trim().toLowerCase() === normalizedCaptain
      );
      if (dupCap) {
        return {
          status: 409,
          body: {
            error: `Captain "${captainName.trim()}" is already leading ${dupCap.name}. Please enter a unique captain name.`,
          },
        };
      }
    }

    if (!stagedRes.error && Array.isArray(stagedRes.data)) {
      const dupStaged = stagedRes.data.find(
        (p: any) =>
          typeof p.name === 'string' && p.name.trim().toLowerCase() === normalizedCaptain
      );
      if (dupStaged) {
        return {
          status: 409,
          body: {
            error: `"${captainName.trim()}" is already listed in the staged player roster. Remove or rename the staged player, or enter a unique captain name.`,
          },
        };
      }
    }

    // 3. Authoritative update via dedicated RPC function osl_update_team
    const { data: rpcData, error: rpcError } = await client.rpc('osl_update_team', {
      p_team_id: teamId,
      p_name: name,
      p_captain_name: captainName,
      p_captain_role: captainRole,
    });

    if (rpcError) {
      const msg = rpcError.message || 'Failed to update team via osl_update_team.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : msg.includes('Duplicate Team Name') || msg.includes('Validation Error')
        ? 400
        : 500;
      return {
        status,
        body: { error: msg },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        team: rpcData,
      },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleUpdateTeam:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error updating team.' },
    };
  }
}

/**
 * POST /api/teams/:id/retained
 * Administrator-protected endpoint to register and assign a retained player to a team.
 */
export async function handleAddRetainedPlayer(
  teamId: string,
  rawBody: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to add retained players.' },
    };
  }
  if (!uuidRegex.test(teamId)) {
    return { status: 400, body: { error: 'Invalid teamId (valid UUID required).' } };
  }

  const parsed = addRetainedPlayerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation Error', details: parsed.error.format() },
    };
  }

  const { sessionId, name, role, photoPath, playerId } = parsed.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_add_retained_player', {
      p_session_id: sessionId,
      p_team_id: teamId,
      p_name: name,
      p_role: role,
      p_photo_path: photoPath ?? null,
      p_player_id: playerId ?? null,
    });

    if (error) {
      const msg = error.message || 'Failed to add retained player.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : msg.includes('Duplicate') || msg.includes('Conflict')
        ? 409
        : msg.includes('Validation Error')
        ? 400
        : 500;
      return { status, body: { error: msg } };
    }

    return {
      status: 201,
      body: {
        status: 'success',
        retainedPlayer: data,
      },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleAddRetainedPlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error adding retained player.' },
    };
  }
}

/**
 * DELETE /api/teams/:id/retained/:playerId?sessionId=<UUID>
 * Administrator-protected endpoint to safely remove a retained player from the current session's squad.
 */
export async function handleRemoveRetainedPlayer(
  teamId: string,
  playerId: string,
  sessionId?: string | null,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to remove retained players.' },
    };
  }
  if (!uuidRegex.test(teamId) || !uuidRegex.test(playerId)) {
    return { status: 400, body: { error: 'Invalid teamId or playerId (valid UUID required).' } };
  }
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required query parameter: sessionId (valid UUID required).' },
    };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_remove_retained_player', {
      p_session_id: sessionId,
      p_team_id: teamId,
      p_player_id: playerId,
    });

    if (error) {
      const msg = error.message || 'Failed to remove retained player.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : msg.includes('Protected Asset')
        ? 409
        : 400;
      return { status, body: { error: msg } };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: data,
      },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleRemoveRetainedPlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error removing retained player.' },
    };
  }
}
