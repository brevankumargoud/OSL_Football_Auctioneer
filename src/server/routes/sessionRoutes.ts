import { z } from 'zod';
import {
  anonServerSupabase,
  getServiceRoleSupabase,
  getAuthenticatedServerSupabase,
  isServiceRoleConfigured,
} from '../db.ts';
import { verifyUserAuth } from '../auth.ts';
import type { DbAuctionSession } from '../../types/database.ts';
import { validateSquadCompositionConfig } from '../../utils/purseProtection.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const squadCompositionSchema = z.object({
  minSquadSize: z
    .number({ message: 'Minimum Squad Size must be a valid integer.' })
    .int('Minimum Squad Size must be a whole number.')
    .positive('Minimum Squad Size must be greater than zero.'),
  minPoolAPlayers: z
    .number({ message: 'Minimum Players from Pool A must be a valid integer.' })
    .int('Minimum Players from Pool A must be a whole number.')
    .nonnegative('Minimum Players from Pool A must be zero or greater.')
    .nullable(),
  minPoolBPlayers: z
    .number({ message: 'Minimum Players from Pool B must be a valid integer.' })
    .int('Minimum Players from Pool B must be a whole number.')
    .nonnegative('Minimum Players from Pool B must be zero or greater.'),
  exactPoolAAllocation: z.boolean().optional().default(false),
});

const transitionStageSchema = z.object({
  nextStage: z.enum([
    'pool_a',
    'pool_a_unsold',
    'pool_b',
    'pool_b_unsold',
    'unsold_final',
    'concluded',
  ] as const),
});

const updateInitialPurseSchema = z.object({
  initialPursePerTeam: z
    .number({ message: 'Initial purse per team must be a valid number.' })
    .positive('Initial purse per team must be greater than zero.')
    .optional(),
  poolABasePrice: z.number().nonnegative('Pool A base price must be non-negative.').optional(),
  poolAMinIncrement: z.number().positive('Pool A minimum increment must be positive.').optional(),
  poolBBasePrice: z.number().nonnegative('Pool B base price must be non-negative.').optional(),
  poolBMinIncrement: z.number().positive('Pool B minimum increment must be positive.').optional(),
});

export async function handleGetActiveSession(): Promise<{ status: number; body: any }> {
  try {
    // 1. Search for live or paused tournament session
    const { data: liveSessions, error: liveErr } = await anonServerSupabase
      .from('auction_sessions')
      .select('*')
      .in('status', ['live', 'paused'])
      .order('updated_at', { ascending: false })
      .limit(1);

    if (liveErr) {
      console.error('[SessionRoutes] Error querying live auction sessions:', liveErr);
      return {
        status: 500,
        body: { error: `Failed to query live auction session: ${liveErr.message}` },
      };
    }

    if (liveSessions && liveSessions.length > 0) {
      return {
        status: 200,
        body: { session: liveSessions[0] as DbAuctionSession },
      };
    }

    // 2. Search for draft or setup session
    const { data: upcomingSessions, error: upcomingErr } = await anonServerSupabase
      .from('auction_sessions')
      .select('*')
      .in('status', ['draft', 'setup'])
      .order('updated_at', { ascending: false })
      .limit(1);

    if (upcomingErr) {
      console.error('[SessionRoutes] Error querying upcoming auction sessions:', upcomingErr);
      return {
        status: 500,
        body: { error: `Failed to query setup auction session: ${upcomingErr.message}` },
      };
    }

    if (upcomingSessions && upcomingSessions.length > 0) {
      return {
        status: 200,
        body: { session: upcomingSessions[0] as DbAuctionSession },
      };
    }

    // 3. Fallback to latest created session
    const { data: fallbackSessions, error: fallbackErr } = await anonServerSupabase
      .from('auction_sessions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(1);

    if (fallbackErr) {
      console.error('[SessionRoutes] Error querying fallback auction session:', fallbackErr);
      return {
        status: 500,
        body: { error: `Failed to query fallback auction session: ${fallbackErr.message}` },
      };
    }

    if (fallbackSessions && fallbackSessions.length > 0) {
      return {
        status: 200,
        body: { session: fallbackSessions[0] as DbAuctionSession },
      };
    }

    return {
      status: 404,
      body: { error: 'No auction sessions found in database.' },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleGetActiveSession:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while resolving active session.' },
    };
  }
}

async function executeSessionLifecycleRpc(
  sessionId: string,
  rpcName: 'osl_start_session' | 'osl_pause_session' | 'osl_resume_session' | 'osl_stop_session',
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }
  if (!uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: 'Invalid sessionId (valid UUID required).' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc(rpcName, { p_session_id: sessionId });
    if (error) {
      const msg = error.message || `Failed to execute ${rpcName}.`;
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : 400;
      return { status, body: { error: msg } };
    }

    const { data: updatedSession } = await client
      .from('auction_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();

    return {
      status: 200,
      body: {
        status: 'success',
        result: data,
        session: updatedSession || null,
      },
    };
  } catch (err: any) {
    console.error(`[SessionRoutes] Unexpected error in ${rpcName}:`, err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}

export function handleStartSession(sessionId: string, authHeader?: string | null) {
  return executeSessionLifecycleRpc(sessionId, 'osl_start_session', authHeader);
}

export function handlePauseSession(sessionId: string, authHeader?: string | null) {
  return executeSessionLifecycleRpc(sessionId, 'osl_pause_session', authHeader);
}

export function handleResumeSession(sessionId: string, authHeader?: string | null) {
  return executeSessionLifecycleRpc(sessionId, 'osl_resume_session', authHeader);
}

export function handleStopSession(sessionId: string, authHeader?: string | null) {
  return executeSessionLifecycleRpc(sessionId, 'osl_stop_session', authHeader);
}

export async function handleTransitionStage(
  sessionId: string,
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
  if (!uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: 'Invalid sessionId (valid UUID required).' } };
  }

  const parsed = transitionStageSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation Error', details: parsed.error.format() },
    };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_transition_stage', {
      p_session_id: sessionId,
      p_next_stage: parsed.data.nextStage,
    });

    if (error) {
      const msg = error.message || 'Failed to transition auction stage.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : 400;
      return { status, body: { error: msg } };
    }

    const { data: updatedSession } = await client
      .from('auction_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();

    return {
      status: 200,
      body: {
        status: 'success',
        result: data,
        session: updatedSession || null,
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleTransitionStage:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}

/**
 * GET /api/setup/settings
 * Retrieves the centralized setup configuration (initialPursePerTeam) independently of any live session.
 */
export async function handleGetSetupSettings(): Promise<{ status: number; body: any }> {
  try {
    const { data, error } = await anonServerSupabase
      .from('auction_setup_settings')
      .select('*')
      .eq('id', 'default')
      .single();

    if (error) {
      return {
        status: 500,
        body: { error: `Failed to fetch setup settings: ${error.message}` },
      };
    }

    return {
      status: 200,
      body: {
        initialPursePerTeam: Number(data?.initial_purse_per_team ?? 100000),
        minSquadSize: Number(data?.min_squad_size ?? 1),
        minPoolAPlayers:
          data?.min_pool_a_players === null || data?.min_pool_a_players === undefined
            ? null
            : Number(data.min_pool_a_players),
        minPoolBPlayers: Number(data?.min_pool_b_players ?? 0),
        exactPoolAAllocation: Boolean(data?.exact_pool_a_allocation),
        poolABasePrice:
          data?.pool_a_base_price === null || data?.pool_a_base_price === undefined
            ? undefined
            : Number(data.pool_a_base_price),
        poolAMinIncrement:
          data?.pool_a_min_increment === null || data?.pool_a_min_increment === undefined
            ? undefined
            : Number(data.pool_a_min_increment),
        poolBBasePrice:
          data?.pool_b_base_price === null || data?.pool_b_base_price === undefined
            ? undefined
            : Number(data.pool_b_base_price),
        poolBMinIncrement:
          data?.pool_b_min_increment === null || data?.pool_b_min_increment === undefined
            ? undefined
            : Number(data.pool_b_min_increment),
        updatedAt: data?.updated_at || null,
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleGetSetupSettings:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}

/**
 * PATCH /api/setup/settings
 * Updates the centralized Initial Purse Per Team setting for future/next auction session initialization
 * WITHOUT modifying any current live, paused, or completed auction's initial/remaining purse.
 */
export async function handleUpdateSetupSettings(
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

  const parsed = updateInitialPurseSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation Error', details: parsed.error.format() },
    };
  }

  const {
    initialPursePerTeam,
    poolABasePrice,
    poolAMinIncrement,
    poolBBasePrice,
    poolBMinIncrement,
  } = parsed.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const patchPayload: Record<string, any> = {
      id: 'default',
      updated_at: new Date().toISOString(),
    };
    if (initialPursePerTeam !== undefined) {
      patchPayload.initial_purse_per_team = initialPursePerTeam;
    }
    if (poolABasePrice !== undefined) {
      patchPayload.pool_a_base_price = poolABasePrice;
    }
    if (poolAMinIncrement !== undefined) {
      patchPayload.pool_a_min_increment = poolAMinIncrement;
    }
    if (poolBBasePrice !== undefined) {
      patchPayload.pool_b_base_price = poolBBasePrice;
    }
    if (poolBMinIncrement !== undefined) {
      patchPayload.pool_b_min_increment = poolBMinIncrement;
    }

    const { data: upserted, error: upsertErr } = await client
      .from('auction_setup_settings')
      .upsert(patchPayload, { onConflict: 'id' })
      .select()
      .single();

    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || 'Failed to save setup settings.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        initialPursePerTeam: Number(upserted.initial_purse_per_team),
        poolABasePrice:
          upserted.pool_a_base_price === null || upserted.pool_a_base_price === undefined
            ? undefined
            : Number(upserted.pool_a_base_price),
        poolAMinIncrement:
          upserted.pool_a_min_increment === null || upserted.pool_a_min_increment === undefined
            ? undefined
            : Number(upserted.pool_a_min_increment),
        poolBBasePrice:
          upserted.pool_b_base_price === null || upserted.pool_b_base_price === undefined
            ? undefined
            : Number(upserted.pool_b_base_price),
        poolBMinIncrement:
          upserted.pool_b_min_increment === null || upserted.pool_b_min_increment === undefined
            ? undefined
            : Number(upserted.pool_b_min_increment),
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleUpdateSetupSettings:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}

/**
 * POST /api/sessions/new
 * Atomically terminates any previous non-completed session (preserving all historical records),
 * creates a fresh live session with the global initial_purse_per_team snapshot,
 * and carries over pool configurations, captains, and retained players.
 */
export async function handleCreateAndStartNewSession(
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

  const title = typeof rawBody?.title === 'string' ? rawBody.title.trim() : null;
  const seasonLabel =
    typeof rawBody?.seasonLabel === 'string' ? rawBody.seasonLabel.trim() : null;

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_create_and_start_session', {
      p_title: title || null,
      p_season_label: seasonLabel || null,
    });

    if (error) {
      const msg = error.message || 'Failed to create and start new auction session.';
      const status = msg.includes('Access Denied') ? 403 : 400;
      return { status, body: { error: msg } };
    }

    const newSessionId = data?.session_id;
    let newSession = null;
    if (newSessionId) {
      const { data: sessRow } = await client
        .from('auction_sessions')
        .select('*')
        .eq('id', newSessionId)
        .single();
      newSession = sessRow || null;
    }

    return {
      status: 201,
      body: {
        status: 'success',
        result: data,
        session: newSession,
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleCreateAndStartNewSession:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}

/**
 * POST /api/sessions/reset-all
 * Complete Auction Data Wipe (Fresh Auction Day Reset).
 * Atomically wipes all auction data in PostgreSQL, cleans up all player photos
 * from the `player-photos` Storage bucket, and verifies both DB and Storage succeed.
 */
export async function handleResetEntireAuctionData(
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_reset_entire_auction_data');
    if (error) {
      const msg = error.message || 'Failed to reset auction data.';
      const status = msg.includes('Access Denied') ? 403 : 400;
      return { status, body: { error: msg } };
    }

    const freshSessionId = data?.fresh_session_id || null;
    const dbPhotoPaths: string[] = Array.isArray(data?.deleted_photo_paths)
      ? data.deleted_photo_paths.filter((p: any) => typeof p === 'string' && p.trim().length > 0)
      : [];

    // Also scan `player-photos` under `players/` for any orphaned uploads
    const storageClient = (
      isServiceRoleConfigured() ? getServiceRoleSupabase() : client
    ).storage.from('player-photos');
    const allPaths = new Set<string>(dbPhotoPaths);
    const storageErrors: string[] = [];

    const collectFolderFiles = async (prefix: string) => {
      const { data: entries, error: listErr } = await storageClient.list(prefix, { limit: 1000 });
      if (listErr) {
        storageErrors.push(`list(${prefix}): ${listErr.message}`);
        return;
      }
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (!entry.name) continue;
        const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.id === null) {
          await collectFolderFiles(fullPath);
        } else {
          allPaths.add(fullPath);
        }
      }
    };

    await collectFolderFiles('players');

    const pathsToDelete = Array.from(allPaths);
    const failedPaths: string[] = [];

    for (let i = 0; i < pathsToDelete.length; i += 100) {
      const batch = pathsToDelete.slice(i, i + 100);
      const { error: removeErr } = await storageClient.remove(batch);
      if (removeErr) {
        // Fallback: retry with authenticated admin client if service role is unavailable
        const { error: adminRemoveErr } = await client.storage
          .from('player-photos')
          .remove(batch);
        if (adminRemoveErr) {
          storageErrors.push(adminRemoveErr.message);
          failedPaths.push(...batch);
        }
      }
    }

    if (failedPaths.length > 0 || storageErrors.length > 0) {
      return {
        status: 500,
        body: {
          error: `Database reset completed, but Storage photo cleanup was incomplete: ${storageErrors.join('; ')}`,
          storageCleanupComplete: false,
          freshSessionId,
          failedPhotoPaths: failedPaths,
        },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        freshSessionId,
        teamsResetCount: Number(data?.teams_reset_count ?? 0),
        deletedPhotoCount: pathsToDelete.length,
        storageCleanupComplete: true,
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleResetEntireAuctionData:', err);
    return { status: 500, body: { error: err.message || 'Internal server error resetting auction data.' } };
  }
}

/**
 * PATCH /api/sessions/:id/squad-composition
 * Updates per-session squad composition & purse protection thresholds.
 * Validates against existing squad compositions, remaining purses, and active lot state.
 */
export async function handleUpdateSquadComposition(
  sessionId: string,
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
  if (!uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: 'Invalid sessionId (valid UUID required).' } };
  }

  const parsed = squadCompositionSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Validation Error';
    return {
      status: 400,
      body: { error: firstIssue, details: parsed.error.format() },
    };
  }

  const ruleCheck = validateSquadCompositionConfig(parsed.data);
  if (!ruleCheck.valid) {
    return {
      status: 400,
      body: { error: ruleCheck.error || 'Invalid squad composition configuration.' },
    };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_update_squad_composition', {
      p_session_id: sessionId,
      p_min_squad_size: parsed.data.minSquadSize,
      p_min_pool_a_players: parsed.data.minPoolAPlayers,
      p_min_pool_b_players: parsed.data.minPoolBPlayers,
      p_exact_pool_a_allocation: Boolean(parsed.data.exactPoolAAllocation),
    });

    if (error) {
      const msg = error.message || 'Failed to update squad composition settings.';
      const status = msg.includes('Access Denied')
        ? 403
        : msg.includes('not found')
        ? 404
        : 400;
      return { status, body: { error: msg } };
    }

    const { data: updatedSession } = await client
      .from('auction_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();

    return {
      status: 200,
      body: {
        status: 'success',
        result: data,
        session: updatedSession || null,
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleUpdateSquadComposition:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}

/**
 * PATCH /api/setup/squad-composition
 * Saves setup-level squad composition for the next auction session without
 * modifying any historical or completed session records.
 */
export async function handleUpdateSetupSquadComposition(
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

  const parsed = squadCompositionSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Validation Error';
    return {
      status: 400,
      body: { error: firstIssue, details: parsed.error.format() },
    };
  }

  const ruleCheck = validateSquadCompositionConfig(parsed.data);
  if (!ruleCheck.valid) {
    return {
      status: 400,
      body: { error: ruleCheck.error || 'Invalid squad composition configuration.' },
    };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data, error } = await client.rpc('osl_save_setup_squad_composition', {
      p_min_squad_size: parsed.data.minSquadSize,
      p_min_pool_a_players: parsed.data.minPoolAPlayers,
      p_min_pool_b_players: parsed.data.minPoolBPlayers,
      p_exact_pool_a_allocation: Boolean(parsed.data.exactPoolAAllocation),
    });

    if (error) {
      const msg = error.message || 'Failed to save setup squad composition settings.';
      const status = msg.includes('Access Denied') ? 403 : 400;
      return { status, body: { error: msg } };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: data,
        squadComposition: {
          minSquadSize: Number(data?.min_squad_size ?? parsed.data.minSquadSize),
          minPoolAPlayers:
            data?.min_pool_a_players === null || data?.min_pool_a_players === undefined
              ? null
              : Number(data.min_pool_a_players),
          minPoolBPlayers: Number(data?.min_pool_b_players ?? parsed.data.minPoolBPlayers),
          exactPoolAAllocation: Boolean(data?.exact_pool_a_allocation ?? parsed.data.exactPoolAAllocation),
        },
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleUpdateSetupSquadComposition:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}
