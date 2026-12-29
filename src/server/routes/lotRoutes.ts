import { anonServerSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';
import { recordDbTiming } from '../timing.ts';

async function timedDb<T>(fn: () => PromiseLike<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    recordDbTiming(performance.now() - t0);
  }
}

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapLotToResponse(lot: any) {
  const bids = Array.isArray(lot.bids)
    ? lot.bids
        .sort((a: any, b: any) => (a.bid_sequence || 0) - (b.bid_sequence || 0))
        .map((b: any) => ({
          id: b.id,
          bidAmount: Number(b.bid_amount),
          teamName: b.team?.name || 'Unknown Team',
          timestamp: new Date(b.placed_at).toLocaleTimeString('en-IN', { hour12: false }),
        }))
    : [];

  return {
    id: lot.id,
    sessionId: lot.session_id,
    lotNumber: lot.lot_number,
    poolAtDraw: lot.pool_at_draw,
    outcome: lot.outcome,
    basePrice: Number(lot.base_price),
    currentBid: Number(lot.current_bid),
    leadingTeamId: lot.leading_team_id || null,
    leadingTeamName: lot.leading_team?.name || null,
    drawnAt: lot.drawn_at,
    player: lot.player
      ? {
          id: lot.player.id,
          name: lot.player.name,
          role: lot.player.role,
          roleDetail: lot.player.role_detail || lot.player.role,
          pool: lot.player.pool,
          dept: lot.player.dept || 'OSL Player',
          photoUrl: lot.player.photo_url || '',
          photoPath: lot.player.photo_path || null,
          isCaptain: Boolean(lot.player.is_captain),
          isRetained: Boolean(lot.player.is_retained),
        }
      : null,
    bids,
  };
}

/**
 * POST /api/lots/draw
 * Draws the next eligible athlete from the active session pool using PostgreSQL stored procedure osl_draw_next_player.
 * Requires administrator authorization.
 */
export async function handleDrawNextPlayer(
  sessionId?: string | null,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  // 1. Enforce Administrator Authorization
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: 'Unauthorized: Authentication required.' },
    };
  }

  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to draw auction lots.' },
    };
  }

  // 2. Validate Session ID
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: sessionId (valid UUID required).' },
    };
  }

  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;

  try {
    // 3. Execute Authoritative PostgreSQL Draw Function directly (eliminates redundant pre-flight session/lot SELECTs)
    let { data: drawResult, error: drawErr } = await timedDb(() =>
      client.rpc('osl_draw_next_player', {
        p_session_id: sessionId,
      })
    );

    let autoStartedSession: any = null;

    // Preserve draft/setup auto-activation behavior ONLY when the RPC reports a non-live draft/setup session
    if (
      drawErr &&
      typeof drawErr.message === 'string' &&
      /Current status:\s*(draft|setup)/i.test(drawErr.message)
    ) {
      console.log(`[LotRoutes] Auto-activating auction session ${sessionId} via osl_start_session...`);
      const { error: startErr } = await timedDb(() =>
        client.rpc('osl_start_session', {
          p_session_id: sessionId,
        })
      );

      if (startErr) {
        console.error('[LotRoutes] Failed to auto-start session:', startErr);
        return {
          status: 500,
          body: { error: `Failed to activate auction session: ${startErr.message}` },
        };
      }

      const [retryRes, sessRes] = await timedDb(() =>
        Promise.all([
          client.rpc('osl_draw_next_player', { p_session_id: sessionId }),
          client.from('auction_sessions').select('*').eq('id', sessionId).single(),
        ])
      );
      drawResult = retryRes.data;
      drawErr = retryRes.error;
      autoStartedSession = sessRes.data || null;
    }

    if (drawErr) {
      console.error('[LotRoutes] Error executing osl_draw_next_player:', drawErr);
      const msg = drawErr.message || 'Database error executing player draw.';

      if (/not found/i.test(msg)) {
        return {
          status: 404,
          body: { error: msg },
        };
      }
      if (/completed|paused/i.test(msg)) {
        return {
          status: 400,
          body: { error: msg },
        };
      }
      if (msg.includes('Pool exhaustion')) {
        return {
          status: 400,
          body: { error: msg, code: 'POOL_EXHAUSTED' },
        };
      }
      if (msg.includes('Queue empty')) {
        return {
          status: 400,
          body: { error: msg, code: 'UNSOLD_QUEUE_EMPTY' },
        };
      }
      if (msg.includes('active lot is currently on the block')) {
        return {
          status: 409,
          body: { error: msg, code: 'ACTIVE_LOT_EXISTS' },
        };
      }

      return {
        status: 500,
        body: { error: msg },
      };
    }

    const lotId = drawResult?.lot_id;
    if (!lotId) {
      return {
        status: 500,
        body: { error: 'Database function did not return a valid lot_id.', raw: drawResult },
      };
    }

    // 4. Hydrate complete created active lot with athlete dossier
    const { data: lotRecord, error: fetchErr } = await timedDb(() =>
      client
        .from('auction_lots')
        .select(`
          id,
          session_id,
          lot_number,
          pool_at_draw,
          outcome,
          base_price,
          current_bid,
          leading_team_id,
          drawn_at,
          player:players (*),
          leading_team:teams!auction_lots_leading_team_id_fkey (*)
        `)
        .eq('id', lotId)
        .single()
    );

    if (fetchErr || !lotRecord) {
      console.warn('[LotRoutes] Lot created but failed to hydrate full record:', fetchErr);
      return {
        status: 201,
        body: {
          status: 'success',
          session: autoStartedSession,
          lot: {
            id: lotId,
            sessionId,
            lotNumber: drawResult.lot_number,
            basePrice: Number(drawResult.base_price),
            currentBid: Number(drawResult.base_price),
            playerId: drawResult.player_id,
          },
        },
      };
    }

    return {
      status: 201,
      body: {
        status: 'success',
        session: autoStartedSession,
        lot: mapLotToResponse(lotRecord),
      },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleDrawNextPlayer:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while drawing player.' },
    };
  }
}

/**
 * GET /api/lots/active?sessionId=<UUID>
 * Retrieves the currently active lot on the auction block for the requested session.
 * Returns { lot: null } if no lot is currently active.
 */
export async function handleGetActiveLot(
  sessionId?: string | null
): Promise<{ status: number; body: any }> {
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required query parameter: sessionId (valid UUID required).' },
    };
  }

  try {
    const { data: activeLots, error } = await anonServerSupabase
      .from('auction_lots')
      .select(`
        id,
        session_id,
        lot_number,
        pool_at_draw,
        outcome,
        base_price,
        current_bid,
        leading_team_id,
        drawn_at,
        player:players (*),
        leading_team:teams!auction_lots_leading_team_id_fkey (*),
        bids:bids (
          id,
          bid_sequence,
          bid_amount,
          placed_at,
          team:teams (name)
        )
      `)
      .eq('session_id', sessionId)
      .eq('outcome', 'active')
      .order('created_at', { ascending: false })
      .limit(1);

    if (error) {
      console.error('[LotRoutes] Error querying active lot:', error);
      return {
        status: 500,
        body: { error: `Database error querying active lot: ${error.message}` },
      };
    }

    if (!activeLots || activeLots.length === 0) {
      return {
        status: 200,
        body: { lot: null },
      };
    }

    return {
      status: 200,
      body: { lot: mapLotToResponse(activeLots[0]) },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleGetActiveLot:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while fetching active lot.' },
    };
  }
}

/**
 * GET /api/lots/history?sessionId=<UUID>
 * Retrieves settled auction history (sold & unsold lots) and the authoritative FIFO unsold queue.
 */
export async function handleGetLotHistory(
  sessionId?: string | null
): Promise<{ status: number; body: any }> {
  if (!sessionId || !uuidRegex.test(sessionId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required query parameter: sessionId (valid UUID required).' },
    };
  }

  try {
    const [lotsRes, squadsRes] = await Promise.all([
      anonServerSupabase
        .from('auction_lots')
        .select(`
          id,
          session_id,
          player_id,
          lot_number,
          pool_at_draw,
          outcome,
          base_price,
          current_bid,
          final_price,
          winning_team_id,
          unsold_order,
          drawn_at,
          settled_at,
          player:players (
            id,
            name,
            role,
            role_detail,
            pool,
            photo_url,
            photo_path
          ),
          winning_team:teams!auction_lots_winning_team_id_fkey (
            id,
            name
          ),
          bids:bids (
            id,
            bid_sequence,
            bid_amount,
            placed_at,
            team:teams (name)
          )
        `)
        .eq('session_id', sessionId)
        .in('outcome', ['sold', 'unsold'])
        .order('settled_at', { ascending: false })
        .order('lot_number', { ascending: false }),
      anonServerSupabase
        .from('team_squad_members')
        .select('player_id')
        .eq('session_id', sessionId),
    ]);

    if (lotsRes.error) {
      return {
        status: 500,
        body: { error: `Database error querying auction history: ${lotsRes.error.message}` },
      };
    }

    const allSettled = lotsRes.data || [];
    const squadPlayerIds = new Set((squadsRes.data || []).map((s: any) => s.player_id));
    const poolARound2Ids = new Set(
      allSettled
        .filter((l: any) => l.pool_at_draw === 'Pool A Unsold' || l.pool_at_draw === 'Unsold Final')
        .map((l: any) => l.player_id)
    );
    const poolBRound2Ids = new Set(
      allSettled
        .filter((l: any) => l.pool_at_draw === 'Pool B Unsold' || l.pool_at_draw === 'Unsold Final')
        .map((l: any) => l.player_id)
    );

    const poolAUnsoldQueue = allSettled
      .filter(
        (l: any) =>
          l.pool_at_draw === 'Pool A' &&
          l.outcome === 'unsold' &&
          !poolARound2Ids.has(l.player_id) &&
          !squadPlayerIds.has(l.player_id)
      )
      .sort((a: any, b: any) => (a.unsold_order || 0) - (b.unsold_order || 0))
      .map((l: any) => l.player_id);

    const poolBUnsoldQueue = allSettled
      .filter(
        (l: any) =>
          l.pool_at_draw === 'Pool B' &&
          l.outcome === 'unsold' &&
          !poolBRound2Ids.has(l.player_id) &&
          !squadPlayerIds.has(l.player_id)
      )
      .sort((a: any, b: any) => (a.unsold_order || 0) - (b.unsold_order || 0))
      .map((l: any) => l.player_id);

    const unsoldQueue = [...poolAUnsoldQueue, ...poolBUnsoldQueue];

    const history = allSettled.map((l: any) => {
      const settledDate = l.settled_at ? new Date(l.settled_at) : new Date(l.drawn_at);
      const bids = Array.isArray(l.bids)
        ? l.bids
            .sort((a: any, b: any) => (a.bid_sequence || 0) - (b.bid_sequence || 0))
            .map((b: any) => ({
              id: b.id,
              bidAmount: Number(b.bid_amount),
              teamName: b.team?.name || 'Unknown Team',
              timestamp: new Date(b.placed_at).toLocaleTimeString('en-IN', { hour12: false }),
            }))
        : [];

      return {
        id: l.id,
        lotNumber: l.lot_number,
        playerId: l.player_id,
        playerName: l.player?.name || 'Unknown Player',
        role: l.player?.role || 'Midfielder',
        roleDetail: l.player?.role_detail || undefined,
        pool: l.pool_at_draw === 'Unsold Final' ? 'Final Unsold' : l.pool_at_draw,
        outcome: l.outcome as 'sold' | 'unsold',
        basePrice: Number(l.base_price),
        winningTeam: l.winning_team?.name || undefined,
        finalPrice: l.final_price != null ? Number(l.final_price) : undefined,
        photoUrl: l.player?.photo_url || undefined,
        photoPath: l.player?.photo_path || null,
        bids,
        time: settledDate.toLocaleTimeString('en-IN', { hour12: false }),
        settledAt: l.settled_at || l.drawn_at,
        finalizedAt: settledDate.getTime(),
      };
    });

    return {
      status: 200,
      body: { history, unsoldQueue, poolAUnsoldQueue, poolBUnsoldQueue },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleGetLotHistory:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error querying lot history.' },
    };
  }
}

/**
 * POST /api/lots/:id/sold
 * Atomically marks the active lot as sold to the winning team at the accepted price.
 * Invokes PostgreSQL stored procedure osl_mark_lot_sold.
 * Requires administrator authorization.
 */
export async function handleMarkLotSold(
  lotId?: string | null,
  body?: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  // 1. Enforce Administrator Authorization
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: 'Unauthorized: Authentication required.' },
    };
  }

  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to settle lots.' },
    };
  }

  // 2. Validate Parameters
  if (!lotId || !uuidRegex.test(lotId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: lotId (valid UUID required).' },
    };
  }

  const winningTeamId = body?.winningTeamId;
  const finalPrice = Number(body?.finalPrice);

  if (!winningTeamId || !uuidRegex.test(winningTeamId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: winningTeamId (valid UUID required).' },
    };
  }

  if (isNaN(finalPrice) || finalPrice <= 0) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: finalPrice (positive number required).' },
    };
  }

  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;

  try {
    // 3. Execute Authoritative PostgreSQL Settlement Function directly
    // (osl_mark_lot_sold locks FOR UPDATE and validates outcome, leading_team_id, current_bid & bids table)
    const { data: soldResult, error: soldErr } = await timedDb(() =>
      client.rpc('osl_mark_lot_sold', {
        p_lot_id: lotId,
        p_winning_team_id: winningTeamId,
        p_final_price: finalPrice,
      })
    );

    if (soldErr) {
      console.error('[LotRoutes] Error executing osl_mark_lot_sold:', soldErr);
      const msg = soldErr.message || 'Database error settling lot as sold.';
      const status = /not found/i.test(msg) ? 404 : 400;
      const code = msg.includes('No bids were placed')
        ? 'NO_VALID_BID'
        : msg.includes('Bidding mismatch')
        ? 'BID_MISMATCH'
        : undefined;
      return {
        status,
        body: code ? { error: msg, code } : { error: msg },
      };
    }

    if (soldResult?.status === 'already_settled') {
      return {
        status: 200,
        body: { status: 'already_settled', lotId, result: soldResult },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: soldResult,
      },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleMarkLotSold:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while settling lot as sold.' },
    };
  }
}

/**
 * POST /api/lots/:id/unsold
 * Marks the active lot as unsold and assigns sequential FIFO unsold ordering.
 * Invokes PostgreSQL stored procedure osl_mark_lot_unsold.
 * Requires administrator authorization.
 */
export async function handleMarkLotUnsold(
  lotId?: string | null,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  // 1. Enforce Administrator Authorization
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: 'Unauthorized: Authentication required.' },
    };
  }

  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to settle lots.' },
    };
  }

  // 2. Validate Lot ID
  if (!lotId || !uuidRegex.test(lotId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: lotId (valid UUID required).' },
    };
  }

  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;

  try {
    // 3. Execute Authoritative PostgreSQL Unsold Function directly
    // (osl_mark_lot_unsold locks FOR UPDATE and validates outcome and zero bids)
    const { data: unsoldResult, error: unsoldErr } = await timedDb(() =>
      client.rpc('osl_mark_lot_unsold', {
        p_lot_id: lotId,
      })
    );

    if (unsoldErr) {
      console.error('[LotRoutes] Error executing osl_mark_lot_unsold:', unsoldErr);
      const msg = unsoldErr.message || 'Database error marking lot unsold.';
      const status = /not found/i.test(msg) ? 404 : 400;
      return {
        status,
        body: { error: msg },
      };
    }

    if (unsoldResult?.status === 'already_unsold') {
      return {
        status: 200,
        body: { status: 'already_unsold', lotId, result: unsoldResult },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: unsoldResult,
      },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleMarkLotUnsold:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while marking lot unsold.' },
    };
  }
}

/**
 * POST /api/lots/:id/bid
 * Records a validated bid for the active lot via osl_record_bid.
 * Requires administrator authorization.
 */
export async function handleRecordBid(
  lotId?: string | null,
  body?: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  // 1. Enforce Administrator Authorization
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: 'Unauthorized: Authentication required.' },
    };
  }

  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to record bids.' },
    };
  }

  // 2. Validate Parameters
  if (!lotId || !uuidRegex.test(lotId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: lotId (valid UUID required).' },
    };
  }

  const teamId = body?.teamId;
  const amount = Number(body?.amount);

  if (!teamId || !uuidRegex.test(teamId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: teamId (valid UUID required).' },
    };
  }

  if (isNaN(amount) || amount <= 0) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: amount (positive number required).' },
    };
  }

  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;

  try {
    const { data: bidResult, error: bidErr } = await timedDb(() =>
      client.rpc('osl_record_bid', {
        p_lot_id: lotId,
        p_team_id: teamId,
        p_amount: amount,
      })
    );

    if (bidErr) {
      console.error('[LotRoutes] Error executing osl_record_bid:', bidErr);
      return {
        status: 400,
        body: { error: bidErr.message || 'Database error recording bid.' },
      };
    }

    const bidAmount = Number(bidResult?.amount ?? amount);
    const leadingTeamName = String(bidResult?.leading_team || '');
    const bidEntry = bidResult?.bid_id
      ? {
          id: String(bidResult.bid_id),
          bidAmount,
          teamName: leadingTeamName,
          timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
        }
      : null;

    return {
      status: 200,
      body: {
        status: 'success',
        result: bidResult,
        bid: bidEntry,
        activeLotUpdate: {
          lotId,
          currentBid: bidAmount,
          leadingTeamId: teamId,
          leadingTeamName: leadingTeamName || null,
        },
      },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleRecordBid:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while recording bid.' },
    };
  }
}

/**
 * POST /api/lots/:id/undo-bid
 * Atomically reverses the most recently recorded bid on the active lot via osl_undo_last_bid.
 * Requires administrator authorization.
 */
export async function handleUndoLastBid(
  lotId?: string | null,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: 'Unauthorized: Authentication required.' },
    };
  }

  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: 'Forbidden: Administrator privileges required to undo bids.' },
    };
  }

  if (!lotId || !uuidRegex.test(lotId)) {
    return {
      status: 400,
      body: { error: 'Invalid or missing required parameter: lotId (valid UUID required).' },
    };
  }

  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;

  try {
    const { data: undoResult, error: undoErr } = await timedDb(() =>
      client.rpc('osl_undo_last_bid', {
        p_lot_id: lotId,
      })
    );

    if (undoErr) {
      console.error('[LotRoutes] Error executing osl_undo_last_bid:', undoErr);
      return {
        status: 400,
        body: { error: undoErr.message || 'Database error undoing last bid.' },
      };
    }

    let restoredTeamName: string | null = null;
    const restoredTeamId: string | null = undoResult?.restored_team_id || null;
    if (restoredTeamId) {
      const { data: teamRow } = await timedDb(() =>
        client.from('teams').select('name').eq('id', restoredTeamId).single()
      );
      restoredTeamName = teamRow?.name || null;
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: undoResult,
        activeLotUpdate: {
          lotId,
          undoneBidId: undoResult?.undone_bid_id || null,
          currentBid: Number(undoResult?.restored_amount ?? 0),
          leadingTeamId: restoredTeamId,
          leadingTeamName: restoredTeamName,
        },
      },
    };
  } catch (err: any) {
    console.error('[LotRoutes] Unexpected error in handleUndoLastBid:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error while undoing last bid.' },
    };
  }
}
