-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 004
-- File: database/migrations/004_bid_history_sale_validation.sql
-- Description:
--   Hardens `osl_mark_lot_sold` to independently verify that the latest
--   chronological bid in `public.bids` (by `bid_sequence DESC`) matches
--   `p_winning_team_id` and `p_final_price` within the same transaction.
-- ============================================================================

SET search_path = public, auth, pg_temp;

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
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can settle lots.';
  END IF;

  -- Lock lot record
  SELECT * INTO v_lot
  FROM public.auction_lots
  WHERE id = p_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot % not found.', p_lot_id;
  END IF;

  -- Idempotency check: Safe against duplicate submissions
  IF v_lot.outcome = 'sold' AND v_lot.winning_team_id = p_winning_team_id AND v_lot.final_price = p_final_price THEN
    RETURN jsonb_build_object('status', 'already_settled', 'lot_id', p_lot_id);
  END IF;

  IF v_lot.outcome <> 'active' THEN
    RAISE EXCEPTION 'Lot settlement rejected: Lot % is not active (Outcome: %)', p_lot_id, v_lot.outcome;
  END IF;

  -- Lock session record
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

  -- Verify winner corresponds to the accepted auction bidding outcome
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

  -- Independently verify the latest recorded bid in public.bids matches the winning team & final price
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

  -- Lock team record
  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_winning_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_winning_team_id;
  END IF;

  -- Verify remaining purse explicitly
  SELECT remaining_purse INTO v_remaining_purse
  FROM public.team_purse_balances
  WHERE team_id = p_winning_team_id AND session_id = v_lot.session_id;

  IF v_remaining_purse IS NULL OR v_remaining_purse < p_final_price THEN
    RAISE EXCEPTION 'Financial violation: Team % has insufficient purse (₹%) for final price ₹%.',
      v_team.name, coalesce(v_remaining_purse, 0.00), p_final_price;
  END IF;

  -- 1. Settle lot
  UPDATE public.auction_lots
  SET outcome = 'sold',
      winning_team_id = p_winning_team_id,
      final_price = p_final_price,
      settled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_lot_id;

  -- 2. Authoritative squad assignment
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

  -- 3. Auditable purse ledger debit (is_credit = false)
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

  -- 4. Clear active lot from session
  UPDATE public.auction_sessions
  SET active_lot_id = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_lot.session_id;

  -- 5. Audit event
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
