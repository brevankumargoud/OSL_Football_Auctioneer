-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 014 (Mark Remaining Players Unsold on Stop)
-- File: database/migrations/014_stop_session_mark_remaining_unsold.sql
-- Description:
--   Updates `osl_stop_session(p_session_id UUID)` so that when an auction is
--   stopped, every remaining unauctioned player (and any player whose active lot
--   was cancelled on stop) is recorded in `auction_lots` with `outcome = 'unsold'`,
--   combining with previously unsold players to form the final unsold roster.
-- ============================================================================

SET search_path = public, auth, pg_temp;

CREATE OR REPLACE FUNCTION osl_stop_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_cancelled_lot_id UUID;
  v_next_lot_number INT;
  v_next_unsold_order INT;
  v_marked_unsold_count INT := 0;
  v_rem_player RECORD;
  v_base_price NUMERIC(12, 2);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can stop an auction session.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  IF v_session.status = 'completed' THEN
    RAISE EXCEPTION 'Auction session is already completed/concluded.';
  END IF;

  IF v_session.status IN ('draft', 'setup') THEN
    RAISE EXCEPTION 'Cannot stop session: Auction has not started yet (Status: %).', v_session.status;
  END IF;

  v_cancelled_lot_id := v_session.active_lot_id;

  -- Cancel any currently active lot on the block
  UPDATE public.auction_lots
  SET outcome = 'cancelled',
      settled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE session_id = p_session_id
    AND outcome = 'active';

  SELECT coalesce(max(lot_number), 0), coalesce(max(unsold_order), 0)
  INTO v_next_lot_number, v_next_unsold_order
  FROM public.auction_lots
  WHERE session_id = p_session_id;

  -- Mark all remaining un-settled players (not sold, not already unsold, not in squad) as 'unsold'
  FOR v_rem_player IN (
    SELECT p.id, p.pool
    FROM public.players p
    WHERE p.session_id = p_session_id
      AND p.is_captain = false
      AND p.is_retained = false
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = p.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots al
        WHERE al.session_id = p_session_id
          AND al.player_id = p.id
          AND al.outcome IN ('sold', 'unsold')
      )
    ORDER BY p.pool ASC, p.created_at ASC, p.name ASC
  ) LOOP
    v_next_lot_number := v_next_lot_number + 1;
    v_next_unsold_order := v_next_unsold_order + 1;

    SELECT base_price INTO v_base_price
    FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = v_rem_player.pool::TEXT;

    v_base_price := coalesce(
      v_base_price,
      CASE WHEN v_rem_player.pool = 'Pool A' THEN 8000.00 ELSE 4000.00 END
    );

    INSERT INTO public.auction_lots (
      session_id,
      player_id,
      lot_number,
      pool_at_draw,
      outcome,
      base_price,
      current_bid,
      unsold_order,
      drawn_at,
      settled_at
    ) VALUES (
      p_session_id,
      v_rem_player.id,
      v_next_lot_number,
      v_rem_player.pool::TEXT,
      'unsold',
      v_base_price,
      v_base_price,
      v_next_unsold_order,
      clock_timestamp(),
      clock_timestamp()
    );

    v_marked_unsold_count := v_marked_unsold_count + 1;
  END LOOP;

  UPDATE public.auction_sessions
  SET status = 'completed',
      active_stage = 'concluded',
      active_lot_id = NULL,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'session_stopped',
    auth.uid(),
    jsonb_build_object(
      'session_id', p_session_id,
      'previous_status', v_session.status,
      'previous_stage', v_session.active_stage,
      'cancelled_active_lot_id', v_cancelled_lot_id,
      'marked_remaining_unsold_count', v_marked_unsold_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'completed',
    'active_stage', 'concluded',
    'cancelled_active_lot_id', v_cancelled_lot_id,
    'marked_unsold_count', v_marked_unsold_count
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_stop_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_stop_session(UUID) TO authenticated;
