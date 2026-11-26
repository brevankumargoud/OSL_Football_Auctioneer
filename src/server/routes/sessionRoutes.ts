import { z } from 'zod';
import { serverSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';
import type { DbAuctionSession } from '../../types/database.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const transitionStageSchema = z.object({
  nextStage: z.enum(['pool_a', 'pool_b', 'unsold_final', 'concluded'] as const),
});

const updateInitialPurseSchema = z.object({
  initialPursePerTeam: z
    .number({ message: 'Initial purse per team must be a valid number.' })
    .positive('Initial purse per team must be greater than zero.'),
});

export async function handleGetActiveSession(): Promise<{ status: number; body: any }> {
  try {
    // 1. Search for live or paused tournament session
    const { data: liveSessions, error: liveErr } = await serverSupabase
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
    const { data: upcomingSessions, error: upcomingErr } = await serverSupabase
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
    const { data: fallbackSessions, error: fallbackErr } = await serverSupabase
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
  rpcName: 'osl_start_session' | 'osl_pause_session' | 'osl_resume_session',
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
    const { data, error } = await serverSupabase
      .from('auction_setup_settings')
      .select('initial_purse_per_team, updated_at')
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

  const { initialPursePerTeam } = parsed.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const { data: upserted, error: upsertErr } = await client
      .from('auction_setup_settings')
      .upsert(
        {
          id: 'default',
          initial_purse_per_team: initialPursePerTeam,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      )
      .select()
      .single();

    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || 'Failed to save setup initial purse setting.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        initialPursePerTeam: Number(upserted.initial_purse_per_team),
      },
    };
  } catch (err: any) {
    console.error('[SessionRoutes] Unexpected error in handleUpdateSetupSettings:', err);
    return { status: 500, body: { error: err.message || 'Internal server error.' } };
  }
}
