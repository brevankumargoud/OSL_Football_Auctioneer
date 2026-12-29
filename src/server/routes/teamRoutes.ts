import { z } from 'zod';
import { anonServerSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';
import type {
  DbTeam,
  DbTeamPurseBalance,
  DbSquadMemberWithDetails,
} from '../../types/database.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const createTeamSchema = z.object({
  name: z
    .string({ message: 'Team name is required.' })
    .trim()
    .min(1, 'Team name cannot be empty.'),
  captainName: z
    .string({ message: 'Captain name is required.' })
    .trim()
    .min(1, 'Captain name cannot be empty.'),
  captainRole: z.enum(['Forward', 'Midfielder', 'Defender', 'Goalkeeper'] as const, {
    message: 'Captain role must be Forward, Midfielder, Defender, or Goalkeeper.',
  }),
  shortCode: z.string().trim().max(6, 'Short code must be at most 6 characters.').optional().nullable(),
  logoPath: z.string().trim().optional().nullable(),
});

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
    const { data: balances, error } = await anonServerSupabase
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
    let query = anonServerSupabase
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
            team_id,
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
          short_code,
          logo_path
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

    // Overlay immutable session-scoped team snapshots from session_teams (Migration 024)
    // so upcoming edits to public.teams never leak into active/completed session rosters.
    // Gracefully falls back to joined teams columns if snapshot columns are not yet migrated.
    const snapshotMap = new Map<string, { name?: string; short_code?: string; logo_path?: string | null }>();
    try {
      const { data: snapshots } = await anonServerSupabase
        .from('session_teams')
        .select('team_id, team_name, short_code, logo_path')
        .eq('session_id', sessionId);
      if (Array.isArray(snapshots)) {
        for (const s of snapshots as any[]) {
          if (s?.team_id && s?.team_name) {
            snapshotMap.set(s.team_id, {
              name: s.team_name,
              short_code: s.short_code,
              logo_path: s.logo_path ?? null,
            });
          }
        }
      }
    } catch {
      // Pre-migration fallback: keep joined team fields
    }

    const hydratedSquads = (squads || []).map((sm: any) => {
      const snap = snapshotMap.get(sm.team_id);
      const nextLot =
        sm.lot && Array.isArray(sm.lot.bids)
          ? {
              ...sm.lot,
              bids: sm.lot.bids.map((b: any) => {
                const bidSnap = b?.team_id ? snapshotMap.get(b.team_id) : undefined;
                if (!bidSnap?.name) return b;
                return {
                  ...b,
                  team: { ...(b.team || {}), name: bidSnap.name },
                };
              }),
            }
          : sm.lot;

      if (!snap) {
        return { ...sm, lot: nextLot };
      }

      return {
        ...sm,
        lot: nextLot,
        team: {
          ...(sm.team || {}),
          id: sm.team_id,
          name: snap.name || sm.team?.name,
          short_code: snap.short_code || sm.team?.short_code,
          logo_path: snap.logo_path !== undefined ? snap.logo_path : sm.team?.logo_path,
        },
      };
    });

    return {
      status: 200,
      body: { squads: hydratedSquads as unknown as DbSquadMemberWithDetails[] },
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
 * GET /api/teams?includeInactive=true|false
 * Retrieves registered franchise teams (active by default, or all when includeInactive=true).
 */
export async function handleGetTeams(includeInactive: boolean = false): Promise<{ status: number; body: any }> {
  try {
    let query = anonServerSupabase
      .from('teams')
      .select('*')
      .order('name', { ascending: true });

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data: teams, error } = await query;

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
 * POST /api/teams
 * Administrator-protected endpoint to create a new participating team.
 */
export async function handleCreateTeam(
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
      body: { error: 'Forbidden: Administrator privileges required to add teams.' },
    };
  }

  const parsed = createTeamSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Validation Error';
    return {
      status: 400,
      body: { error: firstIssue, details: parsed.error.format() },
    };
  }

  const { name, captainName, captainRole, shortCode, logoPath } = parsed.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_create_team', {
      p_name: name,
      p_captain_name: captainName,
      p_captain_role: captainRole,
      p_short_code: shortCode || null,
      p_logo_path: logoPath || null,
    });

    if (error) {
      const msg = error.message || 'Failed to create team.';
      const status = msg.includes('Access Denied')
        ? 403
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
        team: data,
      },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleCreateTeam:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error creating team.' },
    };
  }
}

/**
 * DELETE /api/teams/:id?sessionId=<UUID?>
 * Administrator-protected endpoint to safely remove or deactivate a team.
 */
export async function handleRemoveTeam(
  teamId: string,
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
      body: { error: 'Forbidden: Administrator privileges required to remove teams.' },
    };
  }
  if (!uuidRegex.test(teamId)) {
    return { status: 400, body: { error: 'Invalid teamId (valid UUID required).' } };
  }
  if (sessionId && !uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: 'Invalid sessionId (valid UUID required).' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_remove_team', {
      p_team_id: teamId,
      p_session_id: sessionId || null,
    });

    if (error) {
      const msg = error.message || 'Failed to remove team.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : msg.includes('Removal blocked')
        ? 409
        : msg.includes('Validation Error')
        ? 400
        : 500;
      return { status, body: { error: msg } };
    }

    const deletableLogoPath = data?.deleted_logo_path;
    if (deletableLogoPath && typeof deletableLogoPath === 'string') {
      await client.storage.from('player-photos').remove([deletableLogoPath]).catch(() => {});
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: data,
      },
    };
  } catch (err: any) {
    console.error('[TeamRoutes] Unexpected error in handleRemoveTeam:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error removing team.' },
    };
  }
}

/**
 * POST /api/teams/:id/restore
 * Administrator-protected endpoint to restore a previously deactivated team for upcoming sessions.
 */
export async function handleRestoreTeam(
  teamId: string,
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
      body: { error: 'Forbidden: Administrator privileges required to restore teams.' },
    };
  }
  if (!uuidRegex.test(teamId)) {
    return { status: 400, body: { error: 'Invalid teamId (valid UUID required).' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_restore_team', {
      p_team_id: teamId,
      p_session_id: sessionId && uuidRegex.test(sessionId) ? sessionId : null,
    });

    if (error) {
      const msg = error.message || 'Failed to restore team.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : msg.includes('Conflict')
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
    console.error('[TeamRoutes] Unexpected error in handleRestoreTeam:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error restoring team.' },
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
      client.from('teams').select('id, name, captain_name').eq('is_active', true),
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
        : msg.includes('Duplicate Team Name') || msg.includes('Conflict')
        ? 409
        : msg.includes('Validation Error')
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

const ALLOWED_CAPTAIN_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_CAPTAIN_PHOTO_BYTES = 5 * 1024 * 1024;

export function validateCaptainPhotoBuffer(
  buffer: Buffer,
  contentType: string
): { valid: boolean; ext?: string; error?: string } {
  if (!ALLOWED_CAPTAIN_PHOTO_TYPES.has(contentType)) {
    return {
      valid: false,
      error: 'Unsupported image format. Only JPEG, PNG, and WebP images are allowed.',
    };
  }

  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Uploaded image file is empty.' };
  }

  if (buffer.length > MAX_CAPTAIN_PHOTO_BYTES) {
    return { valid: false, error: 'Image file size exceeds the 5 MB maximum limit.' };
  }

  const isJpeg =
    buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (contentType === 'image/jpeg' && isJpeg) return { valid: true, ext: 'jpg' };
  if (contentType === 'image/png' && isPng) return { valid: true, ext: 'png' };
  if (contentType === 'image/webp' && isWebp) return { valid: true, ext: 'webp' };

  return {
    valid: false,
    error: 'File contents do not match the declared image format.',
  };
}

/**
 * POST /api/teams/:id/captain-photo
 * Administrator-only server-validated captain photograph upload.
 */
export async function handleUploadCaptainPhoto(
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
      body: { error: 'Forbidden: Administrator privileges required to manage captain photographs.' },
    };
  }
  if (!uuidRegex.test(teamId)) {
    return { status: 400, body: { error: 'Invalid teamId (valid UUID required).' } };
  }

  const contentType = typeof rawBody?.contentType === 'string' ? rawBody.contentType.trim() : '';
  const base64Data = typeof rawBody?.base64Data === 'string' ? rawBody.base64Data.trim() : '';

  if (!base64Data) {
    return { status: 400, body: { error: 'Image payload is required.' } };
  }

  const cleanedBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(cleanedBase64, 'base64');
  const validation = validateCaptainPhotoBuffer(buffer, contentType);
  if (!validation.valid || !validation.ext) {
    return { status: 400, body: { error: validation.error || 'Invalid image file.' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const objectPath = `captains/${teamId}/${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 10)}.${validation.ext}`;

    const { error: uploadErr } = await client.storage
      .from('player-photos')
      .upload(objectPath, buffer, {
        cacheControl: '3600',
        upsert: false,
        contentType,
      });

    if (uploadErr) {
      return {
        status: 400,
        body: { error: uploadErr.message || 'Failed to upload captain photograph to storage.' },
      };
    }

    const { data: rpcData, error: rpcErr } = await client.rpc('osl_update_team_captain_photo', {
      p_team_id: teamId,
      p_captain_photo_path: objectPath,
    });

    if (rpcErr) {
      await client.storage.from('player-photos').remove([objectPath]).catch(() => {});
      return {
        status: 400,
        body: { error: rpcErr.message || 'Failed to save captain photograph reference.' },
      };
    }

    const oldPath = rpcData?.old_photo_path;
    if (oldPath && typeof oldPath === 'string' && oldPath !== objectPath) {
      await client.storage.from('player-photos').remove([oldPath]).catch(() => {});
    }

    const { data: publicUrlData } = client.storage.from('player-photos').getPublicUrl(objectPath);

    return {
      status: 200,
      body: {
        status: 'success',
        captainPhotoPath: objectPath,
        captainPhotoUrl: publicUrlData?.publicUrl || null,
      },
    };
  } catch (err: any) {
    return {
      status: 500,
      body: { error: err.message || 'Internal server error uploading captain photograph.' },
    };
  }
}

export const validateTeamLogoBuffer = validateCaptainPhotoBuffer;

/**
 * POST /api/teams/:id/logo
 * Administrator-only server-validated dedicated team logo upload.
 * Stored under `logos/<teamId>/...` in the `player-photos` bucket, completely separate from captain photos.
 */
export async function handleUploadTeamLogo(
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
      body: { error: 'Forbidden: Administrator privileges required to manage team logos.' },
    };
  }
  if (!uuidRegex.test(teamId)) {
    return { status: 400, body: { error: 'Invalid teamId (valid UUID required).' } };
  }

  const contentType = typeof rawBody?.contentType === 'string' ? rawBody.contentType.trim() : '';
  const base64Data = typeof rawBody?.base64Data === 'string' ? rawBody.base64Data.trim() : '';

  if (!base64Data) {
    return { status: 400, body: { error: 'Image payload is required.' } };
  }

  const cleanedBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(cleanedBase64, 'base64');
  const validation = validateTeamLogoBuffer(buffer, contentType);
  if (!validation.valid || !validation.ext) {
    return { status: 400, body: { error: validation.error || 'Invalid team logo file.' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const objectPath = `logos/${teamId}/${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 10)}.${validation.ext}`;

    const { error: uploadErr } = await client.storage
      .from('player-photos')
      .upload(objectPath, buffer, {
        cacheControl: '3600',
        upsert: false,
        contentType,
      });

    if (uploadErr) {
      return {
        status: 400,
        body: { error: uploadErr.message || 'Failed to upload team logo to storage.' },
      };
    }

    const { data: rpcData, error: rpcErr } = await client.rpc('osl_update_team_logo', {
      p_team_id: teamId,
      p_logo_path: objectPath,
    });

    if (rpcErr) {
      await client.storage.from('player-photos').remove([objectPath]).catch(() => {});
      return {
        status: 400,
        body: { error: rpcErr.message || 'Failed to save team logo reference.' },
      };
    }

    const oldPath = rpcData?.old_logo_path;
    const canDeleteOld = Boolean(rpcData?.can_delete_old);
    if (canDeleteOld && oldPath && typeof oldPath === 'string' && oldPath !== objectPath) {
      await client.storage.from('player-photos').remove([oldPath]).catch(() => {});
    }

    const { data: publicUrlData } = client.storage.from('player-photos').getPublicUrl(objectPath);

    return {
      status: 200,
      body: {
        status: 'success',
        logoPath: objectPath,
        logoUrl: publicUrlData?.publicUrl || null,
      },
    };
  } catch (err: any) {
    return {
      status: 500,
      body: { error: err.message || 'Internal server error uploading team logo.' },
    };
  }
}

/**
 * DELETE /api/teams/:id/logo
 * Administrator-only endpoint to remove a team's dedicated logo reference and safely delete unreferenced file.
 */
export async function handleRemoveTeamLogo(
  teamId: string,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to manage team logos.' },
    };
  }
  if (!uuidRegex.test(teamId)) {
    return { status: 400, body: { error: 'Invalid teamId (valid UUID required).' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data: rpcData, error: rpcErr } = await client.rpc('osl_update_team_logo', {
      p_team_id: teamId,
      p_logo_path: null,
    });

    if (rpcErr) {
      return {
        status: 400,
        body: { error: rpcErr.message || 'Failed to remove team logo reference.' },
      };
    }

    const oldPath = rpcData?.old_logo_path;
    const canDeleteOld = Boolean(rpcData?.can_delete_old);
    if (canDeleteOld && oldPath && typeof oldPath === 'string') {
      await client.storage.from('player-photos').remove([oldPath]).catch(() => {});
    }

    return {
      status: 200,
      body: {
        status: 'success',
        teamId,
        logoPath: null,
      },
    };
  } catch (err: any) {
    return {
      status: 500,
      body: { error: err.message || 'Internal server error removing team logo.' },
    };
  }
}
