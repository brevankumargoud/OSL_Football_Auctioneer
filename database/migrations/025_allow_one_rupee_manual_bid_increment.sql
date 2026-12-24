-- ============================================================================
-- OSL AUCTIONEER // Database Migration 025
-- File: database/migrations/025_allow_one_rupee_manual_bid_increment.sql
-- Description:
--   Updates `public.osl_record_bid` to allow a minimum increment of ₹1 above
--   the current highest bid (instead of forcing `min_bid_increment`, e.g. ₹500).
--
--   Examples:
--     Current bid ₹1,000  -> minimum valid bid ₹1,001
--     Current bid ₹3,500  -> minimum valid bid ₹3,501 (₹3,600 accepted)
--     Current bid ₹10,000 -> minimum valid bid ₹10,001
--     Current bid ₹25,750 -> minimum valid bid ₹25,751
--     Equal or lower bids (₹3,500, ₹3,499) -> REJECTED
--
-- Preserves:
--   - Opening bid >= base price validation.
--   - Row-level locking (`FOR UPDATE`) preventing stale/concurrent lower bids.
--   - Exact Pool A allocation enforcement.
--   - Phase-aware combined Pool A + Pool B reserve check (8-arg call).
--   - `session_teams` participation check and RBAC grants.
--   - Quick-bid button increments (+₹500 / +₹1,000) remain unchanged in UI.
--
-- Safety:
--   - Non-destructive, idempotent. Prepare for manual execution in Supabase SQL Editor.
-- ============================================================================

SET search_path = public, auth, pg_temp;

CREATE OR REPLACE FUNCTION public.osl_record_bid(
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
  v_remaining_purse NUMERIC(12, 2);
  v_player_pool player_pool;
  v_pool_a_base_price NUMERIC(12, 2);
  v_pool_b_base_price NUMERIC(12, 2);
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_proj_reserved NUMERIC(12, 2);
  v_remaining_after NUMERIC(12, 2);
  v_next_seq INT;
  v_bid_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can record bids.';
  END IF;

  -- Serialize concurrent bids on the same lot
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

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.session_teams
    WHERE session_id = v_lot.session_id AND team_id = p_team_id
  ) THEN
    RAISE EXCEPTION 'Bid rejected: Team % is not participating in this auction session.', v_team.name;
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
    -- Minimum increment is ₹1 above current highest bid (quick-bid buttons keep +₹500 / +₹1,000)
    IF p_amount < (v_lot.current_bid + 1.00) THEN
      RAISE EXCEPTION 'Bid amount ₹% must be at least ₹% (strictly greater than current bid ₹%).',
        p_amount, (v_lot.current_bid + 1.00), v_lot.current_bid;
    END IF;
  END IF;

  SELECT pool INTO v_player_pool
  FROM public.players
  WHERE id = v_lot.player_id;

  SELECT base_price INTO v_pool_a_base_price
  FROM public.pool_configurations
  WHERE session_id = v_lot.session_id AND pool_name = 'Pool A';

  SELECT base_price INTO v_pool_b_base_price
  FROM public.pool_configurations
  WHERE session_id = v_lot.session_id AND pool_name = 'Pool B';

  SELECT
    count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool A')::INT,
    count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool B')::INT
  INTO v_pool_a_count, v_pool_b_count
  FROM public.team_squad_members sm
  JOIN public.players p ON p.id = sm.player_id
  WHERE sm.session_id = v_lot.session_id
    AND sm.team_id = p_team_id;

  IF v_session.exact_pool_a_allocation
     AND v_session.min_pool_a_players IS NOT NULL
     AND v_player_pool = 'Pool A'
     AND v_pool_a_count >= v_session.min_pool_a_players THEN
    RAISE EXCEPTION 'Pool A allocation complete: %/% players.',
      v_pool_a_count, v_session.min_pool_a_players;
  END IF;

  v_proj_reserved := public.osl_calculate_combined_reserve(
    v_session.min_pool_a_players,
    v_session.min_pool_b_players,
    v_pool_a_count,
    v_pool_b_count,
    coalesce(v_pool_a_base_price, 0.00),
    coalesce(v_pool_b_base_price, 0.00),
    v_player_pool::TEXT,
    v_session.active_stage::TEXT
  );

  v_remaining_after := v_remaining_purse - p_amount;

  IF v_remaining_after < v_proj_reserved THEN
    RAISE EXCEPTION 'Purse protection violation: Bidding ₹% leaves Team % with ₹%, below the required ₹% reserve.',
      p_amount, v_team.name, v_remaining_after, v_proj_reserved;
  END IF;

  SELECT coalesce(max(bid_sequence), 0) + 1 INTO v_next_seq
  FROM public.bids
  WHERE lot_id = p_lot_id;

  INSERT INTO public.bids (
    lot_id, team_id, bid_sequence, bid_amount, placed_at
  ) VALUES (
    p_lot_id, p_team_id, v_next_seq, p_amount, clock_timestamp()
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

REVOKE ALL ON FUNCTION public.osl_record_bid(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_record_bid(UUID, UUID, NUMERIC) TO authenticated;
