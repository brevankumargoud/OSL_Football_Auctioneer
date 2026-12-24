-- ============================================================================
-- OSL AUCTIONEER // Database Migration 023
-- File: database/migrations/023_fix_combined_reserve_overload.sql
-- Description:
--   Resolves PostgreSQL ambiguity error:
--     function osl_calculate_combined_reserve(
--       integer, integer, integer, integer, numeric, numeric, unknown
--     ) is not unique
--
-- Root Cause:
--   1. Migration 020 created a 7-argument `osl_calculate_combined_reserve`
--      function (ending in `p_active_lot_pool TEXT DEFAULT NULL`).
--   2. Migration 021 ran `CREATE OR REPLACE FUNCTION` with an 8th parameter
--      (`p_session_stage TEXT DEFAULT NULL`). In PostgreSQL, changing the
--      parameter count creates a second overloaded function instead of
--      replacing the original 7-argument version.
--   3. `osl_record_bid` and `osl_mark_lot_sold` were updated in Migration 021
--      to pass 8 arguments, so they resolved unambiguously.
--   4. `osl_update_squad_composition` (from Migration 020) continued calling
--      `osl_calculate_combined_reserve` with 7 arguments where the 7th
--      argument was an untyped `NULL` (`unknown`), which matched both the
--      7-arg and 8-arg overloads equally and caused PostgreSQL to fail.
--
-- Fix:
--   1. Drop the obsolete 7-argument overload of
--      `osl_calculate_combined_reserve`, leaving the phase-aware 8-argument
--      function from Migration 021 as the single authoritative definition.
--   2. Update `osl_update_squad_composition` to pass all 8 arguments
--      explicitly (`NULL::TEXT` for `p_active_lot_pool` and
--      `v_session.active_stage::TEXT` for `p_session_stage`), ensuring
--      unambiguous resolution and phase-aware reserve consistency.
--
-- Safety:
--   - Non-destructive to all table data, sessions, lots, bids, and squads.
--   - Preserves all existing validation rules, exact Pool A allocation logic,
--     combined reserve calculation, and RBAC grants.
--   - Idempotent: safe to re-run if needed.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Remove obsolete 7-argument overload created by Migration 020
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.osl_calculate_combined_reserve(
  INT,
  INT,
  INT,
  INT,
  NUMERIC,
  NUMERIC,
  TEXT
);

-- ----------------------------------------------------------------------------
-- 2. Update `osl_update_squad_composition` to call the authoritative
--    8-argument phase-aware `osl_calculate_combined_reserve` explicitly
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_update_squad_composition(
  p_session_id UUID,
  p_min_squad_size INT,
  p_min_pool_a_players INT,
  p_min_pool_b_players INT,
  p_exact_pool_a_allocation BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_pool_a_base_price NUMERIC(12, 2);
  v_pool_b_base_price NUMERIC(12, 2);
  v_team_rec RECORD;
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_reserved_purse NUMERIC(12, 2);
  v_exact_a BOOLEAN := coalesce(p_exact_pool_a_allocation, false);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can update squad composition settings.';
  END IF;

  IF p_min_squad_size IS NULL OR p_min_squad_size <= 0 THEN
    RAISE EXCEPTION 'Validation Error: Minimum Squad Size must be a positive integer greater than zero.';
  END IF;

  IF p_min_pool_a_players IS NOT NULL AND p_min_pool_a_players < 0 THEN
    RAISE EXCEPTION 'Validation Error: Minimum Players from Pool A must be zero or greater when specified.';
  END IF;

  IF p_min_pool_b_players IS NULL OR p_min_pool_b_players < 0 THEN
    RAISE EXCEPTION 'Validation Error: Minimum Players from Pool B must be a non-negative integer.';
  END IF;

  IF v_exact_a AND p_min_pool_a_players IS NULL THEN
    RAISE EXCEPTION 'Validation Error: Exact Pool A Allocation requires a configured Pool A player count.';
  END IF;

  IF p_min_pool_a_players IS NOT NULL AND (p_min_pool_a_players + p_min_pool_b_players) > p_min_squad_size THEN
    RAISE EXCEPTION 'Validation Error: Sum of Pool A minimum (%) and Pool B minimum (%) cannot exceed Minimum Squad Size (%).',
      p_min_pool_a_players, p_min_pool_b_players, p_min_squad_size;
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  IF v_session.status = 'completed' THEN
    RAISE EXCEPTION 'Cannot update squad composition: Auction session is already completed.';
  END IF;

  IF v_session.active_lot_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM public.auction_lots
    WHERE session_id = p_session_id AND outcome = 'active'
  ) THEN
    RAISE EXCEPTION 'Cannot update squad composition while an active lot is on the auction block.';
  END IF;

  SELECT base_price INTO v_pool_a_base_price
  FROM public.pool_configurations
  WHERE session_id = p_session_id AND pool_name = 'Pool A';

  SELECT base_price INTO v_pool_b_base_price
  FROM public.pool_configurations
  WHERE session_id = p_session_id AND pool_name = 'Pool B';

  v_pool_a_base_price := coalesce(v_pool_a_base_price, 0.00);
  v_pool_b_base_price := coalesce(v_pool_b_base_price, 0.00);

  FOR v_team_rec IN (
    SELECT team_id, team_name, remaining_purse
    FROM public.team_purse_balances
    WHERE session_id = p_session_id
  ) LOOP
    SELECT
      count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool A')::INT,
      count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool B')::INT
    INTO v_pool_a_count, v_pool_b_count
    FROM public.team_squad_members sm
    JOIN public.players p ON p.id = sm.player_id
    WHERE sm.session_id = p_session_id
      AND sm.team_id = v_team_rec.team_id;

    IF v_exact_a AND v_pool_a_count > p_min_pool_a_players THEN
      RAISE EXCEPTION 'Configuration rejected: Team % already has % auctioned Pool A players, exceeding exact allocation of %.',
        v_team_rec.team_name, v_pool_a_count, p_min_pool_a_players;
    END IF;

    v_reserved_purse := public.osl_calculate_combined_reserve(
      p_min_pool_a_players,
      p_min_pool_b_players,
      v_pool_a_count,
      v_pool_b_count,
      v_pool_a_base_price,
      v_pool_b_base_price,
      NULL::TEXT,
      v_session.active_stage::TEXT
    );

    IF v_team_rec.remaining_purse < v_reserved_purse THEN
      RAISE EXCEPTION 'Configuration rejected: Team % has remaining purse ₹%, which is below the required reserve of ₹% under these squad limits.',
        v_team_rec.team_name, v_team_rec.remaining_purse, v_reserved_purse;
    END IF;
  END LOOP;

  UPDATE public.auction_sessions
  SET min_squad_size = p_min_squad_size,
      min_pool_a_players = p_min_pool_a_players,
      min_pool_b_players = p_min_pool_b_players,
      exact_pool_a_allocation = v_exact_a,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'squad_composition_updated',
    auth.uid(),
    jsonb_build_object(
      'min_squad_size', p_min_squad_size,
      'min_pool_a_players', p_min_pool_a_players,
      'min_pool_b_players', p_min_pool_b_players,
      'exact_pool_a_allocation', v_exact_a
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'min_squad_size', p_min_squad_size,
    'min_pool_a_players', p_min_pool_a_players,
    'min_pool_b_players', p_min_pool_b_players,
    'exact_pool_a_allocation', v_exact_a
  );
END;
$$;

REVOKE ALL ON FUNCTION public.osl_update_squad_composition(UUID, INT, INT, INT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_update_squad_composition(UUID, INT, INT, INT, BOOLEAN) TO authenticated;
