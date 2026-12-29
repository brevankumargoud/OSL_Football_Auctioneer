import { z } from 'zod';
import { anonServerSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';
import { calculateReservedPurse, computeTeamSquadCounts } from '../../utils/purseProtection.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const poolConfigItemSchema = z.object({
  poolName: z.enum(['Pool A', 'Pool B', 'Unsold Final'] as const),
  basePrice: z.number().nonnegative('Base price must be non-negative.'),
  minBidIncrement: z.number().positive('Minimum bid increment must be positive.'),
});

const updatePoolConfigsSchema = z.object({
  sessionId: z.string().regex(uuidRegex, 'Valid sessionId UUID is required.'),
  configurations: z.array(poolConfigItemSchema).min(1, 'At least one pool configuration is required.'),
});

/**
 * GET /api/pool-configurations?sessionId=<UUID>
 * Retrieves configured base prices and bid increments for the specified session.
 */
export async function handleGetPoolConfigurations(
  sessionId?: string | null
): Promise<{ status: number; body: any }> {
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required query parameter: sessionId (valid UUID required).' },
    };
  }

  try {
    const { data, error } = await anonServerSupabase
      .from('pool_configurations')
      .select('*')
      .eq('session_id', sessionId)
      .order('pool_name', { ascending: true });

    if (error) {
      return {
        status: 500,
        body: { error: `Database error querying pool configurations: ${error.message}` },
      };
    }

    return {
      status: 200,
      body: { configurations: data || [] },
    };
  } catch (err: any) {
    console.error('[PoolRoutes] Unexpected error in handleGetPoolConfigurations:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error querying pool configurations.' },
    };
  }
}

/**
 * PUT /api/pool-configurations
 * Administrator-protected endpoint to update pool base prices and bid increments.
 * Rejects updates while an active lot is on the auction block.
 */
export async function handleUpdatePoolConfigurations(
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

  const parsed = updatePoolConfigsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation Error', details: parsed.error.format() },
    };
  }

  const { sessionId, configurations } = parsed.data;
  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    // Reject unsafe configuration changes while a lot is actively on the block
    const { data: activeLots, error: lotErr } = await client
      .from('auction_lots')
      .select('id, lot_number')
      .eq('session_id', sessionId)
      .eq('outcome', 'active')
      .limit(1);

    if (lotErr) {
      return {
        status: 500,
        body: { error: `Database error checking active lots: ${lotErr.message}` },
      };
    }

    if (activeLots && activeLots.length > 0) {
      return {
        status: 409,
        body: {
          error: `Cannot update pool configuration while Lot #${activeLots[0].lot_number} is active on the auction block.`,
        },
      };
    }

    // If Pool B base price is being updated, verify existing team purses still cover Pool B reserve
    const poolBCfg = configurations.find((c) => c.poolName === 'Pool B');
    if (poolBCfg) {
      const [sessRes, balRes, squadRes] = await Promise.all([
        client
          .from('auction_sessions')
          .select('min_squad_size, min_pool_a_players, min_pool_b_players')
          .eq('id', sessionId)
          .single(),
        client
          .from('team_purse_balances')
          .select('team_id, team_name, remaining_purse')
          .eq('session_id', sessionId),
        client
          .from('team_squad_members')
          .select('team_id, acquisition_type, player:players(pool)')
          .eq('session_id', sessionId),
      ]);

      if (sessRes.data && balRes.data && squadRes.data) {
        const composition = {
          minSquadSize: Number(sessRes.data.min_squad_size ?? 1),
          minPoolAPlayers:
            sessRes.data.min_pool_a_players === null || sessRes.data.min_pool_a_players === undefined
              ? null
              : Number(sessRes.data.min_pool_a_players),
          minPoolBPlayers: Number(sessRes.data.min_pool_b_players ?? 0),
        };

        const mappedMembers = squadRes.data.map((sm: any) => ({
          teamId: sm.team_id,
          isCaptain: sm.acquisition_type === 'captain',
          isRetained: sm.acquisition_type === 'retained',
          pool: (sm.player?.pool === 'Pool B' ? 'Pool B' : 'Pool A') as 'Pool A' | 'Pool B',
        }));

        for (const team of balRes.data) {
          const counts = computeTeamSquadCounts(team.team_id, mappedMembers);
          const reserved = calculateReservedPurse(composition, counts, poolBCfg.basePrice);
          const remaining = Number(team.remaining_purse);
          if (remaining < reserved) {
            return {
              status: 400,
              body: {
                error: `Pool B base price ₹${poolBCfg.basePrice.toLocaleString('en-IN')} rejected: Team ${team.team_name} has remaining purse ₹${remaining.toLocaleString('en-IN')}, below required reserve ₹${reserved.toLocaleString('en-IN')}.`,
              },
            };
          }
        }
      }
    }

    const rows = configurations.map((c) => ({
      session_id: sessionId,
      pool_name: c.poolName,
      base_price: c.basePrice,
      min_bid_increment: c.minBidIncrement,
      updated_at: new Date().toISOString(),
    }));

    const { data: upserted, error: upsertErr } = await client
      .from('pool_configurations')
      .upsert(rows, { onConflict: 'session_id,pool_name' })
      .select();

    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || 'Failed to save pool configurations.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        configurations: upserted || [],
      },
    };
  } catch (err: any) {
    console.error('[PoolRoutes] Unexpected error in handleUpdatePoolConfigurations:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error updating pool configurations.' },
    };
  }
}
