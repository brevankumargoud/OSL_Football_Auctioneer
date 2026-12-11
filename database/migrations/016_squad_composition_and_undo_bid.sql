-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 016
-- File: database/migrations/016_squad_composition_and_undo_bid.sql
-- Description:
--   1. Adds configurable squad composition fields to `public.auction_sessions`:
--      - `min_squad_size` (required positive integer)
--      - `min_pool_a_players` (nullable non-negative integer)
--      - `min_pool_b_players` (required non-negative integer)
--   2. Adds `osl_calculate_reserved_purse` helper for Dynamic Pool B Purse
--      Reservation.
--   3. Adds `osl_update_squad_composition` admin RPC with validation against
--      existing squad compositions, remaining purses, and active lot state.
--   4. Hardens `osl_record_bid` and `osl_mark_lot_sold` to enforce projected
--      Pool B purse reservation atomically under row locks.
--   5. Adds `osl_undo_last_bid` atomic admin RPC to reverse only the most
--      recent bid on an active lot with audit logging.
--   6. Updates `osl_create_and_start_session` to carry over squad composition
--      settings from the previous session.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Session-level Squad Composition Configuration Columns
-- ----------------------------------------------------------------------------
ALTER TABLE public.auction_sessions
  ADD COLUMN IF NOT EXISTS min_squad_size INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS min_pool_a_players INT NULL,
  ADD COLUMN IF NOT EXISTS min_pool_b_players INT NOT NULL DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE public.auction_sessions
    ADD CONSTRAINT chk_session_min_squad_size_positive CHECK (min_squad_size > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.auction_sessions
    ADD CONSTRAINT chk_session_min_pool_a_non_negative CHECK (min_pool_a_players IS NULL OR min_pool_a_players >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.auction_sessions
    ADD CONSTRAINT chk_session_min_pool_b_non_negative CHECK (min_pool_b_players >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.auction_sessions
    ADD CONSTRAINT chk_session_pool_mins_within_squad CHECK (
      min_pool_a_players IS NULL OR (min_pool_a_players + min_pool_b_players <= min_squad_size)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Dynamic Pool B Purse Reservation Helper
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
  v_rs INT;
  v_rb INT;
  v_ra INT;
  v_reserve_qty INT;
BEGIN
  v_rs := GREATEST(0, coalesce(p_min_squad_size, 1) - coalesce(p_total_squad_size, 0));
  v_rb := GREATEST(0, coalesce(p_min_pool_b, 0) - coalesce(p_pool_b_count, 0));

  IF p_min_pool_a IS NOT NULL THEN
    v_ra := GREATEST(0, p_min_pool_a - coalesce(p_pool_a_count, 0));
    v_reserve_qty := GREATEST(v_rb, v_rs - v_ra, 0);
  ELSE
    v_reserve_qty := v_rb;
  END IF;

  RETURN round(v_reserve_qty * coalesce(p_pool_b_base_price, 0.00), 2);
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Update Squad Composition RPC: osl_update_squad_composition
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_update_squad_composition(
  p_session_id UUID,
  p_min_squad_size INT,
  p_min_pool_a_players INT,
  p_min_pool_b_players INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_pool_b_base_price NUMERIC(12, 2);
  v_team_rec RECORD;
  v_total_squad INT;
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_reserved_purse NUMERIC(12, 2);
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

  SELECT base_price INTO v_pool_b_base_price
  FROM public.pool_configurations
  WHERE session_id = p_session_id AND pool_name = 'Pool B';

  v_pool_b_base_price := coalesce(v_pool_b_base_price, 0.00);

  -- Validate against every team's current squad composition and remaining purse
  FOR v_team_rec IN (
    SELECT team_id, team_name, remaining_purse
    FROM public.team_purse_balances
    WHERE session_id = p_session_id
  ) LOOP
    SELECT
      count(*)::INT,
      count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool A')::INT,
      count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool B')::INT
    INTO v_total_squad, v_pool_a_count, v_pool_b_count
    FROM public.team_squad_members sm
    JOIN public.players p ON p.id = sm.player_id
    WHERE sm.session_id = p_session_id
      AND sm.team_id = v_team_rec.team_id;

    v_reserved_purse := osl_calculate_reserved_purse(
      p_min_squad_size,
      p_min_pool_a_players,
      p_min_pool_b_players,
      v_total_squad,
      v_pool_a_count,
      v_pool_b_count,
      v_pool_b_base_price
    );

    IF v_team_rec.remaining_purse < v_reserved_purse THEN
      RAISE EXCEPTION 'Configuration rejected: Team % has remaining purse ₹%, which is below the required Pool B reserve of ₹% under these squad limits.',
        v_team_rec.team_name, v_team_rec.remaining_purse, v_reserved_purse;
    END IF;
  END LOOP;

  UPDATE public.auction_sessions
  SET min_squad_size = p_min_squad_size,
      min_pool_a_players = p_min_pool_a_players,
      min_pool_b_players = p_min_pool_b_players,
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
      'min_pool_b_players', p_min_pool_b_players
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'min_squad_size', p_min_squad_size,
    'min_pool_a_players', p_min_pool_a_players,
    'min_pool_b_players', p_min_pool_b_players
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_update_squad_composition(UUID, INT, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_update_squad_composition(UUID, INT, INT, INT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Harden `osl_record_bid` with Projected Pool B Purse Reservation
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
  v_pool_b_base_price NUMERIC(12, 2);
  v_total_squad INT;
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

  -- Dynamic Pool B Purse Reservation Check (projected after acquiring this player)
  SELECT pool INTO v_player_pool
  FROM public.players
  WHERE id = v_lot.player_id;

  SELECT base_price INTO v_pool_b_base_price
  FROM public.pool_configurations
  WHERE session_id = v_lot.session_id AND pool_name = 'Pool B';

  SELECT
    count(*)::INT,
    count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool A')::INT,
    count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool B')::INT
  INTO v_total_squad, v_pool_a_count, v_pool_b_count
  FROM public.team_squad_members sm
  JOIN public.players p ON p.id = sm.player_id
  WHERE sm.session_id = v_lot.session_id
    AND sm.team_id = p_team_id;

  v_proj_reserved := osl_calculate_reserved_purse(
    v_session.min_squad_size,
    v_session.min_pool_a_players,
    v_session.min_pool_b_players,
    v_total_squad + 1,
    v_pool_a_count + CASE WHEN v_player_pool = 'Pool A' THEN 1 ELSE 0 END,
    v_pool_b_count + CASE WHEN v_player_pool = 'Pool B' THEN 1 ELSE 0 END,
    coalesce(v_pool_b_base_price, 0.00)
  );

  v_remaining_after := v_remaining_purse - p_amount;

  IF v_remaining_after < v_proj_reserved THEN
    RAISE EXCEPTION 'Purse protection violation: Bidding ₹% leaves Team % with ₹%, below the required ₹% Pool B reserve.',
      p_amount, v_team.name, v_remaining_after, v_proj_reserved;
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

REVOKE ALL ON FUNCTION osl_record_bid(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_record_bid(UUID, UUID, NUMERIC) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Harden `osl_mark_lot_sold` with Projected Pool B Purse Reservation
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
  v_pool_b_base_price NUMERIC(12, 2);
  v_total_squad INT;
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

  SELECT base_price INTO v_pool_b_base_price
  FROM public.pool_configurations
  WHERE session_id = v_lot.session_id AND pool_name = 'Pool B';

  SELECT
    count(*)::INT,
    count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool A')::INT,
    count(*) FILTER (WHERE sm.acquisition_type = 'auction' AND p.pool = 'Pool B')::INT
  INTO v_total_squad, v_pool_a_count, v_pool_b_count
  FROM public.team_squad_members sm
  JOIN public.players p ON p.id = sm.player_id
  WHERE sm.session_id = v_lot.session_id
    AND sm.team_id = p_winning_team_id;

  v_proj_reserved := osl_calculate_reserved_purse(
    v_session.min_squad_size,
    v_session.min_pool_a_players,
    v_session.min_pool_b_players,
    v_total_squad + 1,
    v_pool_a_count + CASE WHEN v_player_pool = 'Pool A' THEN 1 ELSE 0 END,
    v_pool_b_count + CASE WHEN v_player_pool = 'Pool B' THEN 1 ELSE 0 END,
    coalesce(v_pool_b_base_price, 0.00)
  );

  IF (v_remaining_purse - p_final_price) < v_proj_reserved THEN
    RAISE EXCEPTION 'Purse protection violation: Settling at ₹% leaves Team % with ₹%, below the required ₹% Pool B reserve.',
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
    session_id,
    team_id,
    player_id,
    acquisition_type,
    lot_id,
    cost,
    assigned_at
  ) VALUES (
    v_lot.session_id,
    p_winning_team_id,
    v_lot.player_id,
    'auction',
    p_lot_id,
    p_final_price,
    clock_timestamp()
  );

  INSERT INTO public.purse_ledger (
    session_id,
    team_id,
    transaction_type,
    amount,
    is_credit,
    lot_id,
    player_id,
    description,
    created_at
  ) VALUES (
    v_lot.session_id,
    p_winning_team_id,
    'player_purchase',
    p_final_price,
    false,
    p_lot_id,
    v_lot.player_id,
    format('Auction purchase: Lot #%s for ₹%s', v_lot.lot_number, p_final_price),
    clock_timestamp()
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
    'winner', v_team.name,
    'final_price', p_final_price
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Atomic Undo Last Bid RPC: osl_undo_last_bid
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_undo_last_bid(
  p_lot_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_lot RECORD;
  v_session RECORD;
  v_last_bid RECORD;
  v_prev_bid RECORD;
  v_restored_amount NUMERIC(12, 2);
  v_restored_team_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can undo bids.';
  END IF;

  SELECT * INTO v_lot
  FROM public.auction_lots
  WHERE id = p_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot % not found.', p_lot_id;
  END IF;

  IF v_lot.outcome <> 'active' THEN
    RAISE EXCEPTION 'Cannot undo bid: Lot % is not active (Outcome: %). Finalized lots cannot be undone.',
      p_lot_id, v_lot.outcome;
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = v_lot.session_id
  FOR UPDATE;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot undo bid: Session % is not in live status (Current: %).',
      v_session.id, v_session.status;
  END IF;

  IF v_session.active_lot_id IS NULL OR v_session.active_lot_id <> p_lot_id THEN
    RAISE EXCEPTION 'Cannot undo bid: Lot % is not the active lot of session %.',
      p_lot_id, v_session.id;
  END IF;

  SELECT * INTO v_last_bid
  FROM public.bids
  WHERE lot_id = p_lot_id
  ORDER BY bid_sequence DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot undo: No bids have been recorded for this lot.';
  END IF;

  DELETE FROM public.bids
  WHERE id = v_last_bid.id;

  SELECT * INTO v_prev_bid
  FROM public.bids
  WHERE lot_id = p_lot_id
  ORDER BY bid_sequence DESC
  LIMIT 1;

  IF FOUND THEN
    v_restored_amount := v_prev_bid.bid_amount;
    v_restored_team_id := v_prev_bid.team_id;
  ELSE
    v_restored_amount := v_lot.base_price;
    v_restored_team_id := NULL;
  END IF;

  UPDATE public.auction_lots
  SET current_bid = v_restored_amount,
      leading_team_id = v_restored_team_id,
      updated_at = clock_timestamp()
  WHERE id = p_lot_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    v_lot.session_id,
    'bid_undone',
    auth.uid(),
    jsonb_build_object(
      'lot_id', p_lot_id,
      'lot_number', v_lot.lot_number,
      'undone_bid_id', v_last_bid.id,
      'undone_bid_sequence', v_last_bid.bid_sequence,
      'undone_team_id', v_last_bid.team_id,
      'undone_amount', v_last_bid.bid_amount,
      'restored_team_id', v_restored_team_id,
      'restored_amount', v_restored_amount
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'lot_id', p_lot_id,
    'undone_bid_id', v_last_bid.id,
    'undone_amount', v_last_bid.bid_amount,
    'restored_amount', v_restored_amount,
    'restored_team_id', v_restored_team_id
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_undo_last_bid(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_undo_last_bid(UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Carry Over Squad Composition Settings in `osl_create_and_start_session`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_create_and_start_session(
  p_title TEXT DEFAULT NULL,
  p_season_label TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_prev_session RECORD;
  v_new_session_id UUID;
  v_setup_purse NUMERIC(12, 2);
  v_session_count INT;
  v_season_label TEXT;
  v_title TEXT;
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_terminated_count INT := 0;
  v_team_rec RECORD;
  v_cap_player_id UUID;
  v_ret_rec RECORD;
  v_new_ret_player_id UUID;
  v_conflict_name TEXT;
  v_min_squad_size INT;
  v_min_pool_a INT;
  v_min_pool_b INT;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can create and start a new auction session.';
  END IF;

  SELECT count(*) INTO v_pool_a_count
  FROM public.staging_players
  WHERE pool = 'Pool A';

  SELECT count(*) INTO v_pool_b_count
  FROM public.staging_players
  WHERE pool = 'Pool B';

  IF (v_pool_a_count + v_pool_b_count) = 0 THEN
    RAISE EXCEPTION 'Cannot start new session: Add at least one staged player in Pool A or Pool B first.';
  END IF;

  SELECT sp.name INTO v_conflict_name
  FROM public.staging_players sp
  JOIN public.teams t
    ON lower(trim(both ' ' from sp.name)) = lower(trim(both ' ' from t.captain_name))
  LIMIT 1;

  IF v_conflict_name IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate Name Conflict: Player "%" is also assigned as a team captain. Please use unique names.', v_conflict_name;
  END IF;

  SELECT t1.captain_name INTO v_conflict_name
  FROM public.teams t1
  JOIN public.teams t2
    ON t1.id <> t2.id
   AND lower(trim(both ' ' from t1.captain_name)) = lower(trim(both ' ' from t2.captain_name))
  LIMIT 1;

  IF v_conflict_name IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate Captain Conflict: Captain "%" is assigned to more than one team. Please assign unique captains.', v_conflict_name;
  END IF;

  SELECT initial_purse_per_team INTO v_setup_purse
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_purse, 100000.00);

  FOR v_prev_session IN (
    SELECT * FROM public.auction_sessions
    WHERE status IN ('draft', 'setup', 'live', 'paused')
    FOR UPDATE
  ) LOOP
    UPDATE public.auction_lots
    SET outcome = 'cancelled',
        settled_at = clock_timestamp(),
        updated_at = clock_timestamp()
    WHERE session_id = v_prev_session.id AND outcome = 'active';

    UPDATE public.auction_sessions
    SET status = 'completed',
        active_stage = 'concluded',
        active_lot_id = NULL,
        updated_at = clock_timestamp()
    WHERE id = v_prev_session.id;

    INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
    VALUES (
      v_prev_session.id,
      'session_terminated',
      auth.uid(),
      jsonb_build_object(
        'terminated_session_id', v_prev_session.id,
        'previous_status', v_prev_session.status,
        'reason', 'replaced_by_new_session'
      )
    );

    v_terminated_count := v_terminated_count + 1;
  END LOOP;

  SELECT * INTO v_prev_session
  FROM public.auction_sessions
  ORDER BY created_at DESC
  LIMIT 1;

  SELECT count(*) INTO v_session_count FROM public.auction_sessions;
  v_season_label := coalesce(nullif(trim(p_season_label), ''), v_prev_session.season_label, '2025-26 Season');
  v_title := coalesce(nullif(trim(p_title), ''), format('OSL Auction Session #%s', v_session_count + 1));
  v_min_squad_size := coalesce(v_prev_session.min_squad_size, 1);
  v_min_pool_a := v_prev_session.min_pool_a_players;
  v_min_pool_b := coalesce(v_prev_session.min_pool_b_players, 0);

  INSERT INTO public.auction_sessions (
    season_label,
    title,
    status,
    active_stage,
    active_lot_id,
    is_live_started,
    initial_purse_per_team,
    min_squad_size,
    min_pool_a_players,
    min_pool_b_players
  ) VALUES (
    v_season_label,
    v_title,
    'live',
    'pool_a',
    NULL,
    true,
    v_setup_purse,
    v_min_squad_size,
    v_min_pool_a,
    v_min_pool_b
  ) RETURNING id INTO v_new_session_id;

  INSERT INTO public.players (
    id,
    session_id,
    staging_player_id,
    name,
    role,
    role_detail,
    pool,
    dept,
    photo_url,
    photo_path,
    notes,
    is_captain,
    is_retained,
    created_at,
    updated_at
  )
  SELECT
    gen_random_uuid(),
    v_new_session_id,
    sp.id,
    sp.name,
    sp.role,
    sp.role_detail,
    sp.pool,
    sp.dept,
    sp.photo_url,
    sp.photo_path,
    sp.notes,
    false,
    false,
    clock_timestamp(),
    clock_timestamp()
  FROM public.staging_players sp;

  IF v_prev_session.id IS NOT NULL THEN
    INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
    SELECT v_new_session_id, pool_name, base_price, min_bid_increment
    FROM public.pool_configurations
    WHERE session_id = v_prev_session.id
    ON CONFLICT (session_id, pool_name) DO NOTHING;
  END IF;

  INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
  VALUES
    (v_new_session_id, 'Pool A', 8000.00, 500.00),
    (v_new_session_id, 'Pool B', 4000.00, 500.00),
    (v_new_session_id, 'Unsold Final', 4000.00, 500.00)
  ON CONFLICT (session_id, pool_name) DO NOTHING;

  FOR v_team_rec IN (SELECT * FROM public.teams) LOOP
    v_cap_player_id := NULL;

    IF v_prev_session.id IS NOT NULL THEN
      SELECT p.id INTO v_cap_player_id
      FROM public.team_squad_members sm
      JOIN public.players p ON p.id = sm.player_id
      WHERE sm.session_id = v_prev_session.id
        AND sm.team_id = v_team_rec.id
        AND sm.acquisition_type = 'captain'
      LIMIT 1;
    END IF;

    IF v_cap_player_id IS NOT NULL THEN
      SELECT * INTO v_ret_rec FROM public.players WHERE id = v_cap_player_id;

      IF EXISTS (
        SELECT 1 FROM public.players
        WHERE session_id = v_new_session_id
          AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_team_rec.captain_name))
      ) THEN
        RAISE EXCEPTION 'Duplicate Name Conflict: Captain "%" conflicts with a player in the same session.', v_team_rec.captain_name;
      END IF;

      INSERT INTO public.players (
        session_id, name, role, role_detail, pool, dept, photo_url, photo_path, is_captain, is_retained
      ) VALUES (
        v_new_session_id,
        v_team_rec.captain_name,
        v_team_rec.captain_role,
        format('%s (Captain)', v_team_rec.captain_role),
        'Pool A',
        'Captain',
        v_ret_rec.photo_url,
        v_ret_rec.photo_path,
        true,
        false
      ) RETURNING id INTO v_cap_player_id;
    ELSE
      IF EXISTS (
        SELECT 1 FROM public.players
        WHERE session_id = v_new_session_id
          AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_team_rec.captain_name))
      ) THEN
        RAISE EXCEPTION 'Duplicate Name Conflict: Captain "%" conflicts with a player in the same session.', v_team_rec.captain_name;
      END IF;

      INSERT INTO public.players (
        session_id, name, role, role_detail, pool, dept, is_captain, is_retained
      ) VALUES (
        v_new_session_id,
        v_team_rec.captain_name,
        v_team_rec.captain_role,
        format('%s (Captain)', v_team_rec.captain_role),
        'Pool A',
        'Captain',
        true,
        false
      ) RETURNING id INTO v_cap_player_id;
    END IF;

    INSERT INTO public.team_squad_members (
      session_id, team_id, player_id, acquisition_type, lot_id, cost, assigned_at
    ) VALUES (
      v_new_session_id, v_team_rec.id, v_cap_player_id, 'captain', NULL, 0.00, clock_timestamp()
    ) ON CONFLICT (session_id, player_id) DO NOTHING;

    IF v_prev_session.id IS NOT NULL THEN
      FOR v_ret_rec IN (
        SELECT p.*
        FROM public.team_squad_members sm
        JOIN public.players p ON p.id = sm.player_id
        WHERE sm.session_id = v_prev_session.id
          AND sm.team_id = v_team_rec.id
          AND sm.acquisition_type = 'retained'
      ) LOOP
        IF EXISTS (
          SELECT 1 FROM public.players
          WHERE session_id = v_new_session_id
            AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_ret_rec.name))
        ) THEN
          RAISE EXCEPTION 'Duplicate Name Conflict: Retained player "%" conflicts with a staged player or captain in this session.', v_ret_rec.name;
        END IF;

        INSERT INTO public.players (
          session_id, name, role, role_detail, pool, dept, photo_url, photo_path, notes, is_captain, is_retained
        ) VALUES (
          v_new_session_id,
          v_ret_rec.name,
          v_ret_rec.role,
          v_ret_rec.role_detail,
          v_ret_rec.pool,
          v_ret_rec.dept,
          v_ret_rec.photo_url,
          v_ret_rec.photo_path,
          v_ret_rec.notes,
          false,
          true
        ) RETURNING id INTO v_new_ret_player_id;

        INSERT INTO public.team_squad_members (
          session_id, team_id, player_id, acquisition_type, lot_id, cost, assigned_at
        ) VALUES (
          v_new_session_id, v_team_rec.id, v_new_ret_player_id, 'retained', NULL, 0.00, clock_timestamp()
        ) ON CONFLICT (session_id, player_id) DO NOTHING;
      END LOOP;
    END IF;
  END LOOP;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    v_new_session_id,
    'session_created_and_started',
    auth.uid(),
    jsonb_build_object(
      'session_id', v_new_session_id,
      'title', v_title,
      'season_label', v_season_label,
      'initial_purse_per_team', v_setup_purse,
      'min_squad_size', v_min_squad_size,
      'min_pool_a_players', v_min_pool_a,
      'min_pool_b_players', v_min_pool_b,
      'terminated_previous_count', v_terminated_count,
      'cloned_pool_a_count', v_pool_a_count,
      'cloned_pool_b_count', v_pool_b_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', v_new_session_id,
    'title', v_title,
    'season_label', v_season_label,
    'initial_purse_per_team', v_setup_purse,
    'min_squad_size', v_min_squad_size,
    'min_pool_a_players', v_min_pool_a,
    'min_pool_b_players', v_min_pool_b,
    'terminated_previous_count', v_terminated_count
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_create_and_start_session(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_create_and_start_session(TEXT, TEXT) TO authenticated;
