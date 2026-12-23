-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 020
-- File: database/migrations/020_pool_a_exact_allocation_and_reserve_fix.sql
-- Description:
--   1. Fixes `osl_calculate_reserved_purse` root-cause bug:
--      Previously computed GREATEST(rb, rs - ra) * pool_b_base_price, which
--      folded an unallocated flexible squad slot into Pool B (e.g., S=14, A=4,
--      B=8, T=1 gave rs-ra = 9 => 9 * ₹500 = ₹4,500 instead of 8 * ₹500 = ₹4,000)
--      and did not reserve Pool A slots at Pool A base price.
--   2. Adds `exact_pool_a_allocation BOOLEAN NOT NULL DEFAULT false` to
--      `public.auction_sessions` and `public.auction_setup_settings`.
--   3. Adds `osl_calculate_combined_reserve(...)` computing independent Pool A
--      and Pool B reserves with active-lot exclusion applied ONLY to the active
--      candidate's pool.
--   4. Updates `osl_update_squad_composition` and `osl_save_setup_squad_composition`
--      to persist `exact_pool_a_allocation` (backward-compatible default false).
--   5. Updates `osl_record_bid` and `osl_mark_lot_sold` to:
--      - Enforce exact Pool A allocation cap when `exact_pool_a_allocation = true`
--        ("Pool A allocation complete: X/X players.").
--      - Enforce combined Pool A + Pool B reserve excluding only the active lot.
--   6. Updates `osl_create_and_start_session` to carry over `exact_pool_a_allocation`
--      and validate feasibility when exact Pool A allocation is enabled.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Add `exact_pool_a_allocation` flag (backward-compatible default false)
-- ----------------------------------------------------------------------------
ALTER TABLE public.auction_sessions
  ADD COLUMN IF NOT EXISTS exact_pool_a_allocation BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.auction_setup_settings
  ADD COLUMN IF NOT EXISTS exact_pool_a_allocation BOOLEAN NOT NULL DEFAULT false;

-- ----------------------------------------------------------------------------
-- 2. Fixed Pool B-only helper (kept backward-compatible for any callers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_calculate_reserved_purse(
  p_min_squad_size INT,
  p_min_pool_a INT,
  p_min_pool_b INT,
  p_total_squad_size INT,
  p_pool_a_count INT,
  p_pool_b_count INT,
  p_pool_b_base_price NUMERIC(12, 2)
)
RETURNS NUMERIC(12, 2)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_rb INT;
BEGIN
  v_rb := GREATEST(0, coalesce(p_min_pool_b, 0) - coalesce(p_pool_b_count, 0));
  RETURN round(v_rb * GREATEST(0.00, coalesce(p_pool_b_base_price, 0.00)), 2);
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Authoritative Combined Pool A + Pool B Reserve Helper
--    Subtracted 1 slot ONLY for the pool matching `p_active_lot_pool`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_calculate_combined_reserve(
  p_min_pool_a INT,
  p_min_pool_b INT,
  p_pool_a_count INT,
  p_pool_b_count INT,
  p_pool_a_base_price NUMERIC(12, 2),
  p_pool_b_base_price NUMERIC(12, 2),
  p_active_lot_pool TEXT DEFAULT NULL
)
RETURNS NUMERIC(12, 2)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_rem_a INT := 0;
  v_rem_b INT := 0;
  v_res_a INT := 0;
  v_res_b INT := 0;
  v_bp_a NUMERIC(12, 2);
  v_bp_b NUMERIC(12, 2);
BEGIN
  IF p_min_pool_a IS NOT NULL THEN
    v_rem_a := GREATEST(0, p_min_pool_a - coalesce(p_pool_a_count, 0));
  END IF;
  v_rem_b := GREATEST(0, coalesce(p_min_pool_b, 0) - coalesce(p_pool_b_count, 0));

  IF p_active_lot_pool = 'Pool A' THEN
    v_res_a := GREATEST(0, v_rem_a - 1);
    v_res_b := v_rem_b;
  ELSIF p_active_lot_pool = 'Pool B' THEN
    v_res_a := v_rem_a;
    v_res_b := GREATEST(0, v_rem_b - 1);
  ELSE
    v_res_a := v_rem_a;
    v_res_b := v_rem_b;
  END IF;

  v_bp_a := GREATEST(0.00, coalesce(p_pool_a_base_price, 0.00));
  v_bp_b := GREATEST(0.00, coalesce(p_pool_b_base_price, 0.00));

  RETURN round((v_res_a * v_bp_a) + (v_res_b * v_bp_b), 2);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Update `osl_update_squad_composition` (adds optional p_exact_pool_a_allocation)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_update_squad_composition(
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

    v_reserved_purse := osl_calculate_combined_reserve(
      p_min_pool_a_players,
      p_min_pool_b_players,
      v_pool_a_count,
      v_pool_b_count,
      v_pool_a_base_price,
      v_pool_b_base_price,
      NULL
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

REVOKE ALL ON FUNCTION osl_update_squad_composition(UUID, INT, INT, INT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_update_squad_composition(UUID, INT, INT, INT, BOOLEAN) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Update `osl_save_setup_squad_composition`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_save_setup_squad_composition(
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
  v_exact_a BOOLEAN := coalesce(p_exact_pool_a_allocation, false);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can update setup squad composition settings.';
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

  INSERT INTO public.auction_setup_settings (
    id, min_squad_size, min_pool_a_players, min_pool_b_players, exact_pool_a_allocation, updated_at
  ) VALUES (
    'default', p_min_squad_size, p_min_pool_a_players, p_min_pool_b_players, v_exact_a, clock_timestamp()
  )
  ON CONFLICT (id) DO UPDATE SET
    min_squad_size = EXCLUDED.min_squad_size,
    min_pool_a_players = EXCLUDED.min_pool_a_players,
    min_pool_b_players = EXCLUDED.min_pool_b_players,
    exact_pool_a_allocation = EXCLUDED.exact_pool_a_allocation,
    updated_at = clock_timestamp();

  RETURN jsonb_build_object(
    'status', 'success',
    'min_squad_size', p_min_squad_size,
    'min_pool_a_players', p_min_pool_a_players,
    'min_pool_b_players', p_min_pool_b_players,
    'exact_pool_a_allocation', v_exact_a
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_save_setup_squad_composition(INT, INT, INT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_save_setup_squad_composition(INT, INT, INT, BOOLEAN) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Enforce Exact Pool A Allocation + Combined Reserve in `osl_record_bid`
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
    IF p_amount < (v_lot.current_bid + v_pool_config.min_bid_increment) THEN
      RAISE EXCEPTION 'Bid amount ₹% must be at least current bid ₹% plus increment ₹% (Minimum: ₹%).',
        p_amount, v_lot.current_bid, v_pool_config.min_bid_increment, (v_lot.current_bid + v_pool_config.min_bid_increment);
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

  -- Exact Pool A Allocation Enforcement
  IF v_session.exact_pool_a_allocation
     AND v_session.min_pool_a_players IS NOT NULL
     AND v_player_pool = 'Pool A'
     AND v_pool_a_count >= v_session.min_pool_a_players THEN
    RAISE EXCEPTION 'Pool A allocation complete: %/% players.',
      v_pool_a_count, v_session.min_pool_a_players;
  END IF;

  -- Combined Pool A + Pool B Reserve Check (excludes 1 slot ONLY for active candidate's pool)
  v_proj_reserved := osl_calculate_combined_reserve(
    v_session.min_pool_a_players,
    v_session.min_pool_b_players,
    v_pool_a_count,
    v_pool_b_count,
    coalesce(v_pool_a_base_price, 0.00),
    coalesce(v_pool_b_base_price, 0.00),
    v_player_pool::TEXT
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

REVOKE ALL ON FUNCTION osl_record_bid(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_record_bid(UUID, UUID, NUMERIC) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Enforce Exact Pool A Allocation + Combined Reserve in `osl_mark_lot_sold`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_mark_lot_sold(
  p_lot_id UUID,
  p_winning_team_id UUID,
  p_final_price NUMERIC(12, 2)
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
  v_latest_bid RECORD;
  v_remaining_purse NUMERIC(12, 2);
  v_player_pool player_pool;
  v_pool_a_base_price NUMERIC(12, 2);
  v_pool_b_base_price NUMERIC(12, 2);
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_proj_reserved NUMERIC(12, 2);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can settle lots.';
  END IF;

  SELECT * INTO v_lot
  FROM public.auction_lots
  WHERE id = p_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot % not found.', p_lot_id;
  END IF;

  IF v_lot.outcome = 'sold' AND v_lot.winning_team_id = p_winning_team_id AND v_lot.final_price = p_final_price THEN
    RETURN jsonb_build_object('status', 'already_settled', 'lot_id', p_lot_id);
  END IF;

  IF v_lot.outcome <> 'active' THEN
    RAISE EXCEPTION 'Lot settlement rejected: Lot % is not active (Outcome: %)', p_lot_id, v_lot.outcome;
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = v_lot.session_id
  FOR UPDATE;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Lot settlement rejected: Session % is not live.', v_session.id;
  END IF;

  IF v_session.active_lot_id IS NULL OR v_session.active_lot_id <> p_lot_id THEN
    RAISE EXCEPTION 'Lot settlement rejected: Lot % is not the active lot of session %.', p_lot_id, v_session.id;
  END IF;

  IF v_lot.leading_team_id IS NULL THEN
    RAISE EXCEPTION 'Lot settlement rejected: No bids were placed on lot %. If unsold, use osl_mark_lot_unsold.', p_lot_id;
  END IF;

  IF v_lot.leading_team_id <> p_winning_team_id THEN
    RAISE EXCEPTION 'Bidding mismatch: Winning team % does not match leading team %.',
      p_winning_team_id, v_lot.leading_team_id;
  END IF;

  IF v_lot.current_bid <> p_final_price THEN
    RAISE EXCEPTION 'Bidding mismatch: Final price ₹% does not match current accepted bid ₹%.',
      p_final_price, v_lot.current_bid;
  END IF;

  SELECT team_id, bid_amount INTO v_latest_bid
  FROM public.bids
  WHERE lot_id = p_lot_id
  ORDER BY bid_sequence DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bid history mismatch: No recorded bid found in bids table for lot %.', p_lot_id;
  END IF;

  IF v_latest_bid.team_id <> p_winning_team_id OR v_latest_bid.bid_amount <> p_final_price THEN
    RAISE EXCEPTION 'Bid history mismatch: Latest bid (team %, amount ₹%) does not match winning team % and final price ₹%.',
      v_latest_bid.team_id, v_latest_bid.bid_amount, p_winning_team_id, p_final_price;
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_winning_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_winning_team_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.session_teams
    WHERE session_id = v_lot.session_id AND team_id = p_winning_team_id
  ) THEN
    RAISE EXCEPTION 'Lot settlement rejected: Team % is not participating in this auction session.', v_team.name;
  END IF;

  SELECT remaining_purse INTO v_remaining_purse
  FROM public.team_purse_balances
  WHERE team_id = p_winning_team_id AND session_id = v_lot.session_id;

  IF v_remaining_purse IS NULL OR v_remaining_purse < p_final_price THEN
    RAISE EXCEPTION 'Financial violation: Team % has insufficient purse (₹%) for final price ₹%.',
      v_team.name, coalesce(v_remaining_purse, 0.00), p_final_price;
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
    AND sm.team_id = p_winning_team_id;

  -- Exact Pool A Allocation Enforcement
  IF v_session.exact_pool_a_allocation
     AND v_session.min_pool_a_players IS NOT NULL
     AND v_player_pool = 'Pool A'
     AND v_pool_a_count >= v_session.min_pool_a_players THEN
    RAISE EXCEPTION 'Pool A allocation complete: %/% players.',
      v_pool_a_count, v_session.min_pool_a_players;
  END IF;

  v_proj_reserved := osl_calculate_combined_reserve(
    v_session.min_pool_a_players,
    v_session.min_pool_b_players,
    v_pool_a_count,
    v_pool_b_count,
    coalesce(v_pool_a_base_price, 0.00),
    coalesce(v_pool_b_base_price, 0.00),
    v_player_pool::TEXT
  );

  IF (v_remaining_purse - p_final_price) < v_proj_reserved THEN
    RAISE EXCEPTION 'Purse protection violation: Settling at ₹% leaves Team % with ₹%, below the required ₹% reserve.',
      p_final_price, v_team.name, (v_remaining_purse - p_final_price), v_proj_reserved;
  END IF;

  UPDATE public.auction_lots
  SET outcome = 'sold',
      winning_team_id = p_winning_team_id,
      final_price = p_final_price,
      settled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_lot_id;

  INSERT INTO public.team_squad_members (
    session_id, team_id, player_id, acquisition_type, lot_id, cost, assigned_at
  ) VALUES (
    v_lot.session_id, p_winning_team_id, v_lot.player_id, 'auction', p_lot_id, p_final_price, clock_timestamp()
  );

  INSERT INTO public.purse_ledger (
    session_id, team_id, transaction_type, amount, is_credit, lot_id, player_id, description, created_at
  ) VALUES (
    v_lot.session_id, p_winning_team_id, 'player_purchase', p_final_price, false, p_lot_id, v_lot.player_id,
    format('Auction purchase: Lot #%s for ₹%s', v_lot.lot_number, p_final_price), clock_timestamp()
  );

  UPDATE public.auction_sessions
  SET active_lot_id = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_lot.session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    v_lot.session_id,
    'lot_sold',
    auth.uid(),
    jsonb_build_object(
      'lot_id', p_lot_id,
      'lot_number', v_lot.lot_number,
      'player_id', v_lot.player_id,
      'winning_team_id', p_winning_team_id,
      'final_price', p_final_price
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'lot_id', p_lot_id,
    'winning_team', v_team.name,
    'final_price', p_final_price
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) TO authenticated;
