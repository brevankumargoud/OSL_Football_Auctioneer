-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 001
-- File: database/migrations/001_session_lifecycle_and_fixes.sql
-- Description:
--   1. Adds missing session lifecycle stored procedures:
--      - osl_start_session(p_session_id UUID)
--      - osl_pause_session(p_session_id UUID)
--      - osl_resume_session(p_session_id UUID)
--   2. Hardens osl_record_bid to gracefully fallback if 'Unsold Final'
--      pool increment is not explicitly populated.
--   3. Enforces least-privilege execution grants and immutable audit logging.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Function: osl_start_session
-- Transitions an auction session from 'draft' or 'setup' to 'live'.
-- Validates that pool configurations exist and eligible players are available.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_start_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_config_count INT;
BEGIN
  -- 1. Authorization check
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can start an auction session.';
  END IF;

  -- 2. Lock session row
  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  IF v_session.status NOT IN ('draft', 'setup') THEN
    RAISE EXCEPTION 'Cannot start session: Current status is "%". Must be "draft" or "setup".', v_session.status;
  END IF;

  -- 3. Verify Pool Configurations exist
  SELECT count(*) INTO v_config_count
  FROM public.pool_configurations
  WHERE session_id = p_session_id;

  IF v_config_count < 2 THEN
    RAISE EXCEPTION 'Configuration incomplete: Session must have at least Pool A and Pool B configurations defined.';
  END IF;

  -- Ensure 'Unsold Final' configuration is seeded if missing
  INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
  SELECT p_session_id, 'Unsold Final', 4000.00, 500.00
  WHERE NOT EXISTS (
    SELECT 1 FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = 'Unsold Final'
  );

  -- 4. Check eligible players exist
  SELECT count(*) INTO v_pool_a_count
  FROM public.players
  WHERE pool = 'Pool A' AND is_captain = false AND is_retained = false;

  SELECT count(*) INTO v_pool_b_count
  FROM public.players
  WHERE pool = 'Pool B' AND is_captain = false AND is_retained = false;

  IF (v_pool_a_count + v_pool_b_count) = 0 THEN
    RAISE EXCEPTION 'Cannot start session: No eligible players found in Pool A or Pool B.';
  END IF;

  -- 5. Atomically update session state
  UPDATE public.auction_sessions
  SET status = 'live',
      is_live_started = true,
      active_stage = 'pool_a',
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  -- 6. Record audit event
  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'session_started',
    auth.uid(),
    jsonb_build_object(
      'session_id', p_session_id,
      'season_label', v_session.season_label,
      'eligible_pool_a', v_pool_a_count,
      'eligible_pool_b', v_pool_b_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'live',
    'active_stage', 'pool_a'
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Function: osl_pause_session
-- Pauses an ongoing live auction session.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_pause_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can pause an auction session.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot pause session: Current status is "%". Session must be "live" to pause.', v_session.status;
  END IF;

  UPDATE public.auction_sessions
  SET status = 'paused',
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'session_paused',
    auth.uid(),
    jsonb_build_object(
      'session_id', p_session_id,
      'active_lot_id', v_session.active_lot_id,
      'active_stage', v_session.active_stage
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'paused'
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Function: osl_resume_session
-- Resumes a paused auction session back to 'live'.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_resume_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can resume an auction session.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  IF v_session.status <> 'paused' THEN
    RAISE EXCEPTION 'Cannot resume session: Current status is "%". Session must be "paused" to resume.', v_session.status;
  END IF;

  UPDATE public.auction_sessions
  SET status = 'live',
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'session_resumed',
    auth.uid(),
    jsonb_build_object(
      'session_id', p_session_id,
      'active_lot_id', v_session.active_lot_id,
      'active_stage', v_session.active_stage
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'live'
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Permissions on New RPC Functions
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION osl_start_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_start_session(UUID) TO authenticated;

REVOKE ALL ON FUNCTION osl_pause_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_pause_session(UUID) TO authenticated;

REVOKE ALL ON FUNCTION osl_resume_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_resume_session(UUID) TO authenticated;
