-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 008 (Post-Attempt 2 Corrections)
-- File: database/migrations/008_post_attempt2_fixes.sql
-- Description:
--   1. Extends `session_stage` enum with `pool_a_unsold` and `pool_b_unsold`
--      and updates `pool_configurations` / `auction_lots` CHECK constraints.
--   2. Updates `osl_draw_next_player`, `osl_record_bid`, and `osl_transition_stage`
--      to enforce:
--      Pool A -> Pool A Unsold -> Pool B -> Pool B Unsold -> Concluded.
--   3. Fixes `osl_emergency_remove_staged_players` to safely remove ALL eligible
--      staged players across all pools (cleaning up cancelled/pending lots with
--      no bids/squads) while protecting captains, retained, and historical players.
--   4. Adds `osl_remove_retained_player` RPC for safe session-scoped removal.
-- ============================================================================

-- Note: ALTER TYPE ... ADD VALUE must execute outside a transaction block in PostgreSQL.
ALTER TYPE session_stage ADD VALUE IF NOT EXISTS 'pool_a_unsold';
ALTER TYPE session_stage ADD VALUE IF NOT EXISTS 'pool_b_unsold';

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Update CHECK constraints to support 'Pool A Unsold' and 'Pool B Unsold'
-- ----------------------------------------------------------------------------
ALTER TABLE public.pool_configurations
DROP CONSTRAINT IF EXISTS pool_configurations_pool_name_check;

ALTER TABLE public.pool_configurations
ADD CONSTRAINT pool_configurations_pool_name_check
CHECK (pool_name IN ('Pool A', 'Pool B', 'Pool A Unsold', 'Pool B Unsold', 'Unsold Final'));

ALTER TABLE public.auction_lots
DROP CONSTRAINT IF EXISTS auction_lots_pool_at_draw_check;

ALTER TABLE public.auction_lots
ADD CONSTRAINT auction_lots_pool_at_draw_check
CHECK (pool_at_draw IN ('Pool A', 'Pool B', 'Pool A Unsold', 'Pool B Unsold', 'Unsold Final'));

-- ----------------------------------------------------------------------------
-- 2. Update `osl_draw_next_player` for Pool A Unsold & Pool B Unsold rounds
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_draw_next_player(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_player_id UUID;
  v_base_price NUMERIC(12, 2);
  v_orig_base_price NUMERIC(12, 2);
  v_pool TEXT;
  v_source_pool TEXT;
  v_lot_number INT;
  v_lot_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can draw auction lots.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found.', p_session_id;
  END IF;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot draw player: Auction session is not live (Current status: %)', v_session.status;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.auction_lots
    WHERE session_id = p_session_id AND outcome = 'active'
  ) THEN
    RAISE EXCEPTION 'An active lot is currently on the block. Settle or cancel it before drawing another.';
  END IF;

  SELECT coalesce(max(lot_number), 0) + 1 INTO v_lot_number
  FROM public.auction_lots
  WHERE session_id = p_session_id;

  -- MAIN POOL DRAWS: pool_a, pool_b
  IF v_session.active_stage IN ('pool_a', 'pool_b') THEN
    v_pool := CASE WHEN v_session.active_stage = 'pool_a' THEN 'Pool A' ELSE 'Pool B' END;

    SELECT base_price INTO v_base_price
    FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = v_pool;

    IF v_base_price IS NULL THEN
      RAISE EXCEPTION 'Configuration missing: Base price not configured for % in session %.', v_pool, p_session_id;
    END IF;

    SELECT p.id INTO v_player_id
    FROM public.players p
    WHERE p.pool = v_pool::player_pool
      AND p.is_captain = false
      AND p.is_retained = false
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots al
        WHERE al.session_id = p_session_id
          AND al.player_id = p.id
          AND al.outcome <> 'cancelled'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = p.id
      )
    ORDER BY random()
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_player_id IS NULL THEN
      RAISE EXCEPTION 'Pool exhaustion: No eligible unauctioned players remaining in %.', v_pool;
    END IF;

  -- POOL UNSOLD ROUNDS: pool_a_unsold, pool_b_unsold (FIFO unsold_order ASC, single re-entry per round)
  ELSIF v_session.active_stage IN ('pool_a_unsold', 'pool_b_unsold') THEN
    v_source_pool := CASE WHEN v_session.active_stage = 'pool_a_unsold' THEN 'Pool A' ELSE 'Pool B' END;
    v_pool := CASE WHEN v_session.active_stage = 'pool_a_unsold' THEN 'Pool A Unsold' ELSE 'Pool B Unsold' END;

    SELECT al.player_id, al.base_price INTO v_player_id, v_orig_base_price
    FROM public.auction_lots al
    WHERE al.session_id = p_session_id
      AND al.pool_at_draw = v_source_pool
      AND al.outcome = 'unsold'
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots round2_al
        WHERE round2_al.session_id = p_session_id
          AND round2_al.player_id = al.player_id
          AND round2_al.pool_at_draw = v_pool
          AND round2_al.outcome <> 'cancelled'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = al.player_id
      )
    ORDER BY al.unsold_order ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_player_id IS NULL THEN
      RAISE EXCEPTION 'Queue empty: No queued unsold players remaining in %.', v_pool;
    END IF;

    SELECT base_price INTO v_base_price
    FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = v_pool;

    IF v_base_price IS NULL THEN
      SELECT base_price INTO v_base_price
      FROM public.pool_configurations
      WHERE session_id = p_session_id AND pool_name = v_source_pool;
    END IF;

    v_base_price := coalesce(v_base_price, v_orig_base_price);

  -- LEGACY FALLBACK: unsold_final
  ELSIF v_session.active_stage = 'unsold_final' THEN
    v_pool := 'Unsold Final';

    SELECT al.player_id, al.base_price INTO v_player_id, v_orig_base_price
    FROM public.auction_lots al
    WHERE al.session_id = p_session_id
      AND al.pool_at_draw IN ('Pool A', 'Pool B')
      AND al.outcome = 'unsold'
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots final_al
        WHERE final_al.session_id = p_session_id
          AND final_al.player_id = al.player_id
          AND final_al.pool_at_draw = 'Unsold Final'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = al.player_id
      )
    ORDER BY al.unsold_order ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_player_id IS NULL THEN
      RAISE EXCEPTION 'Queue empty: No queued unsold players remaining for clearance.';
    END IF;

    SELECT base_price INTO v_base_price
    FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = 'Unsold Final';

    v_base_price := coalesce(v_base_price, v_orig_base_price);

  ELSE
    RAISE EXCEPTION 'Cannot draw: Session stage % is not eligible for player draws.', v_session.active_stage;
  END IF;

  INSERT INTO public.auction_lots (
    session_id,
    player_id,
    lot_number,
    pool_at_draw,
    outcome,
    base_price,
    current_bid,
    drawn_at
  ) VALUES (
    p_session_id,
    v_player_id,
    v_lot_number,
    v_pool,
    'active',
    v_base_price,
    v_base_price,
    clock_timestamp()
  ) RETURNING id INTO v_lot_id;

  UPDATE public.auction_sessions
  SET active_lot_id = v_lot_id,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'lot_drawn',
    auth.uid(),
    jsonb_build_object(
      'lot_id', v_lot_id,
      'lot_number', v_lot_number,
      'player_id', v_player_id,
      'pool', v_pool,
      'base_price', v_base_price
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'lot_id', v_lot_id,
    'lot_number', v_lot_number,
    'player_id', v_player_id,
    'base_price', v_base_price
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Update `osl_record_bid` to resolve increment for Pool A Unsold / Pool B Unsold
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_record_bid(
  p_lot_id UUID,
  p_team_id UUID,
  p_amount NUMERIC(12, 2)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_lot RECORD;
  v_session RECORD;
  v_team RECORD;
  v_pool_config RECORD;
  v_lookup_pool TEXT;
  v_remaining_purse NUMERIC(12, 2);
  v_next_seq INT;
  v_bid_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can record bids.';
  END IF;

  SELECT * INTO v_lot
  FROM public.auction_lots
  WHERE id = p_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot % not found.', p_lot_id;
  END IF;

  IF v_lot.outcome <> 'active' THEN
    RAISE EXCEPTION 'Bid rejected: Lot % is not currently active (Status: %).', p_lot_id, v_lot.outcome;
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = v_lot.session_id
  FOR UPDATE;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Bid rejected: Session % is not in live status (Current: %).', v_session.id, v_session.status;
  END IF;

  IF v_session.active_lot_id IS NULL OR v_session.active_lot_id <> p_lot_id THEN
    RAISE EXCEPTION 'Bid rejected: Lot % is not the active lot of session %.', p_lot_id, v_session.id;
  END IF;

  SELECT * INTO v_pool_config
  FROM public.pool_configurations
  WHERE session_id = v_lot.session_id AND pool_name = v_lot.pool_at_draw;

  IF NOT FOUND OR v_pool_config.min_bid_increment IS NULL THEN
    v_lookup_pool := CASE
      WHEN v_lot.pool_at_draw = 'Pool A Unsold' THEN 'Pool A'
      WHEN v_lot.pool_at_draw = 'Pool B Unsold' THEN 'Pool B'
      ELSE v_lot.pool_at_draw
    END;
    SELECT * INTO v_pool_config
    FROM public.pool_configurations
    WHERE session_id = v_lot.session_id AND pool_name = v_lookup_pool;
  END IF;

  IF NOT FOUND OR v_pool_config.min_bid_increment IS NULL THEN
    RAISE EXCEPTION 'Configuration missing: Minimum bid increment not configured for % in session %.',
      v_lot.pool_at_draw, v_lot.session_id;
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  SELECT remaining_purse INTO v_remaining_purse
  FROM public.team_purse_balances
  WHERE team_id = p_team_id AND session_id = v_lot.session_id;

  IF v_remaining_purse IS NULL THEN
    RAISE EXCEPTION 'Financial integrity error: Could not calculate purse balance for team % in session %.',
      v_team.name, v_lot.session_id;
  END IF;

  IF v_remaining_purse < p_amount THEN
    RAISE EXCEPTION 'Insufficient funds: Team % has remaining purse of ₹%, cannot bid ₹%.',
      v_team.name, v_remaining_purse, p_amount;
  END IF;

  IF v_lot.leading_team_id IS NULL THEN
    IF p_amount < v_lot.base_price THEN
      RAISE EXCEPTION 'Opening bid of ₹% must be at least the base price of ₹%.', p_amount, v_lot.base_price;
    END IF;
  ELSE
    IF p_amount < (v_lot.current_bid + v_pool_config.min_bid_increment) THEN
      RAISE EXCEPTION 'Bid amount ₹% must be at least current bid ₹% plus increment ₹% (Minimum: ₹%).',
        p_amount, v_lot.current_bid, v_pool_config.min_bid_increment, (v_lot.current_bid + v_pool_config.min_bid_increment);
    END IF;
  END IF;

  SELECT coalesce(max(bid_sequence), 0) + 1 INTO v_next_seq
  FROM public.bids
  WHERE lot_id = p_lot_id;

  INSERT INTO public.bids (
    lot_id,
    team_id,
    bid_sequence,
    bid_amount,
    placed_at
  ) VALUES (
    p_lot_id,
    p_team_id,
    v_next_seq,
    p_amount,
    clock_timestamp()
  ) RETURNING id INTO v_bid_id;

  UPDATE public.auction_lots
  SET current_bid = p_amount,
      leading_team_id = p_team_id,
      updated_at = clock_timestamp()
  WHERE id = p_lot_id;

  RETURN jsonb_build_object(
    'status', 'success',
    'bid_id', v_bid_id,
    'bid_sequence', v_next_seq,
    'amount', p_amount,
    'leading_team', v_team.name
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Update `osl_transition_stage` for Pool A -> Pool A Unsold -> Pool B -> Pool B Unsold -> Concluded
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_transition_stage(
  p_session_id UUID,
  p_next_stage session_stage
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_active_lot_exists BOOLEAN;
  v_remaining_pool_a INT;
  v_remaining_pool_a_unsold INT;
  v_remaining_pool_b INT;
  v_remaining_pool_b_unsold INT;
  v_new_status session_status;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can transition auction stages.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found.', p_session_id;
  END IF;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot transition auction stage: Session % is in "%" status (Must be "live" to transition stages).',
      p_session_id, v_session.status;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.auction_lots
    WHERE session_id = p_session_id AND outcome = 'active'
  ) INTO v_active_lot_exists;

  IF v_active_lot_exists THEN
    RAISE EXCEPTION 'Cannot transition stage while a lot is actively on the auction block.';
  END IF;

  -- Compute remaining counts
  SELECT count(*) INTO v_remaining_pool_a
  FROM public.players p
  WHERE p.pool = 'Pool A' AND p.is_captain = false AND p.is_retained = false
    AND NOT EXISTS (
      SELECT 1 FROM public.auction_lots al
      WHERE al.session_id = p_session_id AND al.player_id = p.id AND al.outcome <> 'cancelled'
    );

  SELECT count(*) INTO v_remaining_pool_a_unsold
  FROM public.auction_lots al
  WHERE al.session_id = p_session_id
    AND al.pool_at_draw = 'Pool A'
    AND al.outcome = 'unsold'
    AND NOT EXISTS (
      SELECT 1 FROM public.auction_lots r2
      WHERE r2.session_id = p_session_id AND r2.player_id = al.player_id
        AND r2.pool_at_draw = 'Pool A Unsold' AND r2.outcome <> 'cancelled'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.team_squad_members sm
      WHERE sm.session_id = p_session_id AND sm.player_id = al.player_id
    );

  SELECT count(*) INTO v_remaining_pool_b
  FROM public.players p
  WHERE p.pool = 'Pool B' AND p.is_captain = false AND p.is_retained = false
    AND NOT EXISTS (
      SELECT 1 FROM public.auction_lots al
      WHERE al.session_id = p_session_id AND al.player_id = p.id AND al.outcome <> 'cancelled'
    );

  SELECT count(*) INTO v_remaining_pool_b_unsold
  FROM public.auction_lots al
  WHERE al.session_id = p_session_id
    AND al.pool_at_draw = 'Pool B'
    AND al.outcome = 'unsold'
    AND NOT EXISTS (
      SELECT 1 FROM public.auction_lots r2
      WHERE r2.session_id = p_session_id AND r2.player_id = al.player_id
        AND r2.pool_at_draw = 'Pool B Unsold' AND r2.outcome <> 'cancelled'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.team_squad_members sm
      WHERE sm.session_id = p_session_id AND sm.player_id = al.player_id
    );

  -- Enforce strict monotonic transitions
  IF v_session.active_stage = 'pool_a' THEN
    IF v_remaining_pool_a > 0 THEN
      RAISE EXCEPTION 'Cannot advance from Pool A: % Pool A players have not been processed.', v_remaining_pool_a;
    END IF;
    IF v_remaining_pool_a_unsold > 0 AND p_next_stage <> 'pool_a_unsold' THEN
      RAISE EXCEPTION 'Cannot skip Pool A Unsold Round: % Pool A unsold players must be auctioned before Pool B.', v_remaining_pool_a_unsold;
    END IF;
    IF v_remaining_pool_a_unsold = 0 AND p_next_stage NOT IN ('pool_a_unsold', 'pool_b') THEN
      RAISE EXCEPTION 'Illegal stage transition: Cannot advance from pool_a to %.', p_next_stage;
    END IF;

  ELSIF v_session.active_stage = 'pool_a_unsold' THEN
    IF p_next_stage <> 'pool_b' THEN
      RAISE EXCEPTION 'Illegal stage transition: Pool A Unsold Round can only advance to pool_b.';
    END IF;
    IF v_remaining_pool_a_unsold > 0 THEN
      RAISE EXCEPTION 'Cannot advance to Pool B: % Pool A unsold players have not been processed.', v_remaining_pool_a_unsold;
    END IF;

  ELSIF v_session.active_stage = 'pool_b' THEN
    IF v_remaining_pool_b > 0 THEN
      RAISE EXCEPTION 'Cannot advance from Pool B: % Pool B players have not been processed.', v_remaining_pool_b;
    END IF;
    IF v_remaining_pool_b_unsold > 0 AND p_next_stage <> 'pool_b_unsold' THEN
      RAISE EXCEPTION 'Cannot skip Pool B Unsold Round: % Pool B unsold players must be auctioned before concluding.', v_remaining_pool_b_unsold;
    END IF;
    IF v_remaining_pool_b_unsold = 0 AND p_next_stage NOT IN ('pool_b_unsold', 'concluded') THEN
      RAISE EXCEPTION 'Illegal stage transition: Cannot advance from pool_b to %.', p_next_stage;
    END IF;

  ELSIF v_session.active_stage = 'pool_b_unsold' THEN
    IF p_next_stage <> 'concluded' THEN
      RAISE EXCEPTION 'Illegal stage transition: Pool B Unsold Round can only advance to concluded.';
    END IF;
    IF v_remaining_pool_b_unsold > 0 THEN
      RAISE EXCEPTION 'Cannot conclude auction: % Pool B unsold players have not been processed.', v_remaining_pool_b_unsold;
    END IF;

  ELSE
    RAISE EXCEPTION 'Illegal stage transition from % to %.', v_session.active_stage, p_next_stage;
  END IF;

  v_new_status := CASE WHEN p_next_stage = 'concluded' THEN 'completed'::session_status ELSE v_session.status END;

  UPDATE public.auction_sessions
  SET active_stage = p_next_stage,
      status = v_new_status,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'stage_transition',
    auth.uid(),
    jsonb_build_object(
      'from_stage', v_session.active_stage,
      'to_stage', p_next_stage,
      'new_status', v_new_status
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'previous_stage', v_session.active_stage,
    'new_stage', p_next_stage,
    'session_status', v_new_status
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Fix `osl_emergency_remove_staged_players` (All pools; safe cancelled-lot cleanup)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_emergency_remove_staged_players()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_deleted_count INT := 0;
  v_preserved_count INT := 0;
  v_photo_paths TEXT[];
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can execute emergency staged-player removal.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.auction_lots WHERE outcome = 'active') THEN
    RAISE EXCEPTION 'Conflict: Cannot remove staged players while an active lot is on the auction block.';
  END IF;

  -- Eligible staged players across ALL pools:
  -- Not captain, not retained, no squad membership, no settled/active lots, no bids, no purse ledger entries.
  -- Any leftover 'cancelled' or 'pending' lots without bids/ledger are cleaned up safely first.
  CREATE TEMP TABLE tmp_eligible_staged_players ON COMMIT DROP AS
  SELECT p.id, p.photo_path
  FROM public.players p
  WHERE p.is_captain = false
    AND p.is_retained = false
    AND NOT EXISTS (SELECT 1 FROM public.team_squad_members sm WHERE sm.player_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM public.purse_ledger pl WHERE pl.player_id = p.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.auction_lots al
      WHERE al.player_id = p.id AND al.outcome IN ('active', 'sold', 'unsold')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.auction_lots al
      JOIN public.bids b ON b.lot_id = al.id
      WHERE al.player_id = p.id
    );

  SELECT coalesce(array_agg(photo_path) FILTER (WHERE photo_path IS NOT NULL), ARRAY[]::TEXT[])
  INTO v_photo_paths
  FROM tmp_eligible_staged_players;

  -- Remove safe dependent staged lots (cancelled/pending with no bids)
  DELETE FROM public.auction_lots al
  WHERE al.player_id IN (SELECT id FROM tmp_eligible_staged_players)
    AND al.outcome IN ('cancelled', 'pending');

  WITH deleted AS (
    DELETE FROM public.players p
    WHERE p.id IN (SELECT id FROM tmp_eligible_staged_players)
    RETURNING p.id
  )
  SELECT count(*) INTO v_deleted_count FROM deleted;

  SELECT count(*) INTO v_preserved_count FROM public.players;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'emergency_staged_players_removed',
    auth.uid(),
    jsonb_build_object(
      'deleted_count', v_deleted_count,
      'preserved_protected_count', v_preserved_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'deleted_count', v_deleted_count,
    'preserved_protected_count', v_preserved_count,
    'deleted_photo_paths', to_jsonb(v_photo_paths)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Retained Player Safe Removal RPC: `osl_remove_retained_player`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_remove_retained_player(
  p_session_id UUID,
  p_team_id UUID,
  p_player_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_player RECORD;
  v_deleted_squad INT := 0;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can remove retained players.';
  END IF;

  SELECT * INTO v_player
  FROM public.players
  WHERE id = p_player_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player % not found.', p_player_id;
  END IF;

  IF v_player.is_captain THEN
    RAISE EXCEPTION 'Protected Asset: Team captains cannot be removed as retained players.';
  END IF;

  DELETE FROM public.team_squad_members
  WHERE session_id = p_session_id
    AND team_id = p_team_id
    AND player_id = p_player_id
    AND acquisition_type = 'retained';

  GET DIAGNOSTICS v_deleted_squad = ROW_COUNT;

  IF v_deleted_squad = 0 THEN
    RAISE EXCEPTION 'Retained player assignment not found for this team in the active session.';
  END IF;

  -- Preserve players row and purse_ledger/audit history; do not delete Storage photo while historical refs remain
  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'retained_player_removed',
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'player_id', p_player_id,
      'player_name', v_player.name
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'removed_player_id', p_player_id,
    'player_name', v_player.name
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_remove_retained_player(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_remove_retained_player(UUID, UUID, UUID) TO authenticated;
