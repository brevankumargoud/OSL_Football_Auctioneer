-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 013 (Stop Current Auction Session)
-- File: database/migrations/013_stop_auction_session.sql
-- Description:
--   Adds `osl_stop_session(p_session_id UUID)` atomic RPC so an administrator
--   can stop/conclude an active or paused auction session completely from the
--   Live Auction Room, cancelling any unsettled active lot while preserving all
--   completed sales, unsold lots, bids, squad rosters, and purse ledger entries.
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

  -- Cancel any currently active lot on the block without disturbing settled lots
  UPDATE public.auction_lots
  SET outcome = 'cancelled',
      settled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE session_id = p_session_id
    AND outcome = 'active';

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
      'cancelled_active_lot_id', v_cancelled_lot_id
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'completed',
    'active_stage', 'concluded',
    'cancelled_active_lot_id', v_cancelled_lot_id
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_stop_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_stop_session(UUID) TO authenticated;
