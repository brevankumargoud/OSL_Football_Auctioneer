import { serverSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';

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
          dept: lot.player.dept || 'OSL Athlete',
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
  const client = token ? getAuthenticatedServerSupabase(token) : serverSupabase;

  try {
    // 3. Inspect Session
    const { data: session, error: sessionErr } = await client
      .from('auction_sessions')
      .select('id, status, active_stage, active_lot_id, is_live_started')
      .eq('id', sessionId)
      .single();

    if (sessionErr || !session) {
      return {
        status: 404,
        body: { error: `Auction session not found: ${sessionErr?.message || sessionId}` },
      };
    }

    if (session.status === 'completed') {
      return {
        status: 400,
        body: { error: 'Auction session is completed. No further lots can be drawn.' },
      };
    }

    if (session.status === 'paused') {
      return {
        status: 400,
        body: { error: 'Auction session is currently paused. Resume the session before drawing another player.' },
      };
    }

    // If session is still in draft or setup, automatically activate session via osl_start_session
    if (session.status === 'draft' || session.status === 'setup') {
      console.log(`[LotRoutes] Auto-activating auction session ${sessionId} via osl_start_session...`);
      const { error: startErr } = await client.rpc('osl_start_session', {
        p_session_id: sessionId,
      });

      if (startErr) {
        console.error('[LotRoutes] Failed to auto-start session:', startErr);
        return {
          status: 500,
          body: { error: `Failed to activate auction session: ${startErr.message}` },
        };
      }
    }

    // 4. Guard against duplicate active lots: check if a lot is already on the block
    const { data: activeLots, error: activeErr } = await client
      .from('auction_lots')
      .select('id, lot_number')
      .eq('session_id', sessionId)
      .eq('outcome', 'active')
      .limit(1);

    if (activeErr) {
      return {
        status: 500,
        body: { error: `Database error checking active lots: ${activeErr.message}` },
      };
    }

    if (activeLots && activeLots.length > 0) {
      return {
        status: 409,
        body: {
          error: `An active lot (Lot #${activeLots[0].lot_number}) is currently on the auction block. Settle or cancel it before drawing another player.`,
          code: 'ACTIVE_LOT_EXISTS',
          lotId: activeLots[0].id,
        },
      };
    }

    // 5. Execute Authoritative PostgreSQL Draw Function
    const { data: drawResult, error: drawErr } = await client.rpc('osl_draw_next_player', {
      p_session_id: sessionId,
    });

    if (drawErr) {
      console.error('[LotRoutes] Error executing osl_draw_next_player:', drawErr);
      const msg = drawErr.message || 'Database error executing player draw.';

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

    // 6. Fetch complete created active lot with athlete dossier
    const { data: lotRecord, error: fetchErr } = await client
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
      .single();

    if (fetchErr || !lotRecord) {
      console.warn('[LotRoutes] Lot created but failed to hydrate full record:', fetchErr);
      return {
        status: 201,
        body: {
          status: 'success',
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
    const { data: activeLots, error } = await serverSupabase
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
      serverSupabase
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
      serverSupabase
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
  const client = token ? getAuthenticatedServerSupabase(token) : serverSupabase;

  try {
    // 3. Inspect lot record
    const { data: lot, error: lotErr } = await client
      .from('auction_lots')
      .select('id, session_id, outcome, current_bid, leading_team_id')
      .eq('id', lotId)
      .single();

    if (lotErr || !lot) {
      return {
        status: 404,
        body: { error: `Lot not found: ${lotErr?.message || lotId}` },
      };
    }

    if (lot.outcome === 'sold') {
      return {
        status: 200,
        body: { status: 'already_settled', lotId },
      };
    }

    if (lot.outcome !== 'active') {
      return {
        status: 400,
        body: { error: `Cannot settle lot: Lot ${lotId} is not active (Outcome: ${lot.outcome}).` },
      };
    }

    // 4. Strictly require an existing recorded leading bid; never fabricate a bid on settlement
    if (!lot.leading_team_id) {
      return {
        status: 400,
        body: {
          error: 'Cannot mark lot sold: No valid bid has been recorded for this lot. Use Mark Unsold if no team bid.',
          code: 'NO_VALID_BID',
        },
      };
    }

    if (lot.leading_team_id !== winningTeamId || Number(lot.current_bid) !== finalPrice) {
      return {
        status: 400,
        body: {
          error: 'Bidding mismatch: Winning team and final price must match the recorded leading bid.',
          code: 'BID_MISMATCH',
        },
      };
    }

    // 5. Execute Authoritative PostgreSQL Settlement Function
    const { data: soldResult, error: soldErr } = await client.rpc('osl_mark_lot_sold', {
      p_lot_id: lotId,
      p_winning_team_id: winningTeamId,
      p_final_price: finalPrice,
    });

    if (soldErr) {
      console.error('[LotRoutes] Error executing osl_mark_lot_sold:', soldErr);
      return {
        status: 400,
        body: { error: soldErr.message || 'Database error settling lot as sold.' },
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
  const client = token ? getAuthenticatedServerSupabase(token) : serverSupabase;

  try {
    // 3. Inspect lot record
    const { data: lot, error: lotErr } = await client
      .from('auction_lots')
      .select('id, session_id, outcome, leading_team_id')
      .eq('id', lotId)
      .single();

    if (lotErr || !lot) {
      return {
        status: 404,
        body: { error: `Lot not found: ${lotErr?.message || lotId}` },
      };
    }

    if (lot.outcome === 'unsold') {
      return {
        status: 200,
        body: { status: 'already_unsold', lotId },
      };
    }

    if (lot.outcome !== 'active') {
      return {
        status: 400,
        body: { error: `Cannot mark lot unsold: Lot ${lotId} is not active (Outcome: ${lot.outcome}).` },
      };
    }

    // 4. Execute Authoritative PostgreSQL Unsold Function
    const { data: unsoldResult, error: unsoldErr } = await client.rpc('osl_mark_lot_unsold', {
      p_lot_id: lotId,
    });

    if (unsoldErr) {
      console.error('[LotRoutes] Error executing osl_mark_lot_unsold:', unsoldErr);
      return {
        status: 400,
        body: { error: unsoldErr.message || 'Database error marking lot unsold.' },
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
  const client = token ? getAuthenticatedServerSupabase(token) : serverSupabase;

  try {
    const { data: bidResult, error: bidErr } = await client.rpc('osl_record_bid', {
      p_lot_id: lotId,
      p_team_id: teamId,
      p_amount: amount,
    });

    if (bidErr) {
      console.error('[LotRoutes] Error executing osl_record_bid:', bidErr);
      return {
        status: 400,
        body: { error: bidErr.message || 'Database error recording bid.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: bidResult,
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
  const client = token ? getAuthenticatedServerSupabase(token) : serverSupabase;

  try {
    const { data: undoResult, error: undoErr } = await client.rpc('osl_undo_last_bid', {
      p_lot_id: lotId,
    });

    if (undoErr) {
      console.error('[LotRoutes] Error executing osl_undo_last_bid:', undoErr);
      return {
        status: 400,
        body: { error: undoErr.message || 'Database error undoing last bid.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        result: undoResult,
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
