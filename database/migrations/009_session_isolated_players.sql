-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 009 (Attempt 3)
-- File: database/migrations/009_session_isolated_players.sql
-- Description:
--   1. Creates `public.staging_players` to isolate reusable Auction Setup
--      player entries from session-specific `public.players` auction records.
--   2. Adds `session_id` and `staging_player_id` to `public.players` and
--      idempotently backfills existing records.
--   3. Updates `osl_create_and_start_session` and `osl_start_session` to
--      snapshot `staging_players` into fresh `public.players` rows with
--      new UUIDs scoped to the new `session_id`.
--   4. Updates `osl_draw_next_player` and `osl_transition_stage` to filter
--      auctionable players strictly by `p.session_id = p_session_id`.
--   5. Updates `osl_emergency_remove_staged_players` to clear ALL rows from
--      `public.staging_players` while preserving all historical `players`,
--      `auction_lots`, `bids`, `team_squad_members`, `purse_ledger`, and
--      any Storage photo paths still referenced by historical `players`.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Create `public.staging_players` table + RLS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.staging_players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  role player_role NOT NULL,
  role_detail TEXT,
  pool player_pool NOT NULL DEFAULT 'Pool A',
  dept TEXT,
  photo_url TEXT,
  photo_path TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.staging_players ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can read staging players" ON public.staging_players;
CREATE POLICY "Authenticated users can read staging players"
  ON public.staging_players
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins can insert staging players" ON public.staging_players;
CREATE POLICY "Admins can insert staging players"
  ON public.staging_players
  FOR INSERT
  TO authenticated
  WITH CHECK (is_auction_admin());

DROP POLICY IF EXISTS "Admins can update staging players" ON public.staging_players;
CREATE POLICY "Admins can update staging players"
  ON public.staging_players
  FOR UPDATE
  TO authenticated
  USING (is_auction_admin())
  WITH CHECK (is_auction_admin());

DROP POLICY IF EXISTS "Admins can delete staging players" ON public.staging_players;
CREATE POLICY "Admins can delete staging players"
  ON public.staging_players
  FOR DELETE
  TO authenticated
  USING (is_auction_admin());

-- ----------------------------------------------------------------------------
-- 2. Add `session_id` and `staging_player_id` to `public.players` + Backfill
-- ----------------------------------------------------------------------------
ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES public.auction_sessions(id) ON DELETE SET NULL;

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS staging_player_id UUID REFERENCES public.staging_players(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_players_session_id
  ON public.players (session_id);

CREATE INDEX IF NOT EXISTS idx_players_staging_player_id
  ON public.players (staging_player_id);

-- One-time idempotent backfill of existing non-captain, non-retained players into staging_players
DO $$
DECLARE
  v_latest_session_id UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.staging_players) THEN
    INSERT INTO public.staging_players (
      id, name, role, role_detail, pool, dept, photo_url, photo_path, notes, created_at, updated_at
    )
    SELECT
      p.id, p.name, p.role, p.role_detail, p.pool, p.dept, p.photo_url, p.photo_path, p.notes, p.created_at, p.updated_at
    FROM public.players p
    WHERE p.is_captain = false
      AND p.is_retained = false
    ON CONFLICT (id) DO NOTHING;

    UPDATE public.players p
    SET staging_player_id = sp.id
    FROM public.staging_players sp
    WHERE p.id = sp.id
      AND p.staging_player_id IS NULL;
  END IF;

  SELECT id INTO v_latest_session_id
  FROM public.auction_sessions
  ORDER BY created_at DESC
  LIMIT 1;

  -- Associate existing non-captain, non-retained players with their session
  UPDATE public.players p
  SET session_id = coalesce(
    (
      SELECT al.session_id
      FROM public.auction_lots al
      WHERE al.player_id = p.id
      ORDER BY al.drawn_at DESC NULLS LAST, al.created_at DESC
      LIMIT 1
    ),
    (
      SELECT sm.session_id
      FROM public.team_squad_members sm
      WHERE sm.player_id = p.id
      ORDER BY sm.assigned_at DESC
      LIMIT 1
    ),
    v_latest_session_id
  )
  WHERE p.is_captain = false
    AND p.is_retained = false
    AND p.session_id IS NULL
    AND v_latest_session_id IS NOT NULL;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Update `osl_start_session` to snapshot staging_players when needed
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
  v_session_player_count INT;
  v_config_count INT;
  v_setup_purse NUMERIC(12, 2);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can start an auction session.';
  END IF;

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

  SELECT count(*) INTO v_config_count
  FROM public.pool_configurations
  WHERE session_id = p_session_id;

  IF v_config_count < 2 THEN
    RAISE EXCEPTION 'Configuration incomplete: Session must have at least Pool A and Pool B configurations defined.';
  END IF;

  INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
  SELECT p_session_id, 'Unsold Final', 4000.00, 500.00
  WHERE NOT EXISTS (
    SELECT 1 FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = 'Unsold Final'
  );

  -- Snapshot staging_players into session-scoped public.players if none exist yet for this session
  SELECT count(*) INTO v_session_player_count
  FROM public.players
  WHERE session_id = p_session_id AND is_captain = false AND is_retained = false;

  IF v_session_player_count = 0 THEN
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
      p_session_id,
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
  END IF;

  SELECT count(*) INTO v_pool_a_count
  FROM public.players
  WHERE session_id = p_session_id AND pool = 'Pool A' AND is_captain = false AND is_retained = false;

  SELECT count(*) INTO v_pool_b_count
  FROM public.players
  WHERE session_id = p_session_id AND pool = 'Pool B' AND is_captain = false AND is_retained = false;

  IF (v_pool_a_count + v_pool_b_count) = 0 THEN
    RAISE EXCEPTION 'Cannot start session: No eligible staged players found in Pool A or Pool B.';
  END IF;

  SELECT initial_purse_per_team INTO v_setup_purse
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_purse, v_session.initial_purse_per_team, 100000.00);

  IF NOT EXISTS (
    SELECT 1 FROM public.purse_ledger
    WHERE session_id = p_session_id AND transaction_type = 'player_purchase'
  ) THEN
    UPDATE public.teams
    SET initial_purse = v_setup_purse,
        updated_at = clock_timestamp();
  END IF;

  UPDATE public.auction_sessions
  SET status = 'live',
      is_live_started = true,
      active_stage = 'pool_a',
      initial_purse_per_team = v_setup_purse,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'session_started',
    auth.uid(),
    jsonb_build_object(
      'session_id', p_session_id,
      'season_label', v_session.season_label,
      'initial_purse_per_team', v_setup_purse,
      'eligible_pool_a', v_pool_a_count,
      'eligible_pool_b', v_pool_b_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'live',
    'active_stage', 'pool_a',
    'initial_purse_per_team', v_setup_purse
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_start_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_start_session(UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Update `osl_create_and_start_session` to clone staging_players with new UUIDs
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
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can create and start a new auction session.';
  END IF;

  -- 1. Verify eligible staged players exist in staging_players before terminating anything
  SELECT count(*) INTO v_pool_a_count
  FROM public.staging_players
  WHERE pool = 'Pool A';

  SELECT count(*) INTO v_pool_b_count
  FROM public.staging_players
  WHERE pool = 'Pool B';

  IF (v_pool_a_count + v_pool_b_count) = 0 THEN
    RAISE EXCEPTION 'Cannot start new session: No staged players found in Pool A or Pool B.';
  END IF;

  -- 2. Snapshot global Initial Purse Per Team
  SELECT initial_purse_per_team INTO v_setup_purse
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_purse, 100000.00);

  -- 3. Terminate all non-completed sessions and cancel any dangling active lots (preserving history)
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

  -- Re-fetch latest session for config & retained carry-over
  SELECT * INTO v_prev_session
  FROM public.auction_sessions
  ORDER BY created_at DESC
  LIMIT 1;

  SELECT count(*) INTO v_session_count FROM public.auction_sessions;
  v_season_label := coalesce(nullif(trim(p_season_label), ''), v_prev_session.season_label, '2025-26 Season');
  v_title := coalesce(nullif(trim(p_title), ''), format('OSL Auction Session #%s', v_session_count + 1));

  -- 4. Create new live session with snapshotted initial_purse_per_team
  INSERT INTO public.auction_sessions (
    season_label,
    title,
    status,
    active_stage,
    active_lot_id,
    is_live_started,
    initial_purse_per_team
  ) VALUES (
    v_season_label,
    v_title,
    'live',
    'pool_a',
    NULL,
    true,
    v_setup_purse
  ) RETURNING id INTO v_new_session_id;

  -- 5. Snapshot staging_players into fresh session-specific public.players with new UUIDs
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

  -- 6. Copy pool configurations from latest previous session (or seed defaults)
  IF v_prev_session.id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.pool_configurations WHERE session_id = v_prev_session.id
  ) THEN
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

  -- 7. Assign team captains to the new session at ₹0
  FOR v_team_rec IN SELECT * FROM public.teams LOOP
    SELECT id INTO v_cap_player_id
    FROM public.players
    WHERE is_captain = true
      AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_team_rec.captain_name))
    LIMIT 1;

    IF v_cap_player_id IS NOT NULL THEN
      INSERT INTO public.team_squad_members (
        session_id, team_id, player_id, acquisition_type, cost, assigned_at
      ) VALUES (
        v_new_session_id, v_team_rec.id, v_cap_player_id, 'captain', 0.00, clock_timestamp()
      ) ON CONFLICT (session_id, player_id) DO NOTHING;

      INSERT INTO public.purse_ledger (
        session_id, team_id, transaction_type, amount, is_credit, player_id, description
      ) VALUES (
        v_new_session_id, v_team_rec.id, 'retention_allocation', 0.00, false, v_cap_player_id,
        format('Captain assignment: %s (₹0 against purse)', v_team_rec.captain_name)
      );
    END IF;
  END LOOP;

  -- 8. Carry forward retained players from the most recent previous session
  IF v_prev_session.id IS NOT NULL THEN
    FOR v_ret_rec IN (
      SELECT sm.team_id, sm.player_id, p.name AS player_name
      FROM public.team_squad_members sm
      JOIN public.players p ON p.id = sm.player_id
      WHERE sm.session_id = v_prev_session.id
        AND sm.acquisition_type = 'retained'
    ) LOOP
      INSERT INTO public.team_squad_members (
        session_id, team_id, player_id, acquisition_type, cost, assigned_at
      ) VALUES (
        v_new_session_id, v_ret_rec.team_id, v_ret_rec.player_id, 'retained', 0.00, clock_timestamp()
      ) ON CONFLICT (session_id, player_id) DO NOTHING;

      INSERT INTO public.purse_ledger (
        session_id, team_id, transaction_type, amount, is_credit, player_id, description
      ) VALUES (
        v_new_session_id, v_ret_rec.team_id, 'retention_allocation', 0.00, false, v_ret_rec.player_id,
        format('Retained assignment: %s (₹0 against purse)', v_ret_rec.player_name)
      );
    END LOOP;
  END IF;

  -- 9. Audit event for new session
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
      'terminated_previous_sessions', v_terminated_count,
      'eligible_pool_a', v_pool_a_count,
      'eligible_pool_b', v_pool_b_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', v_new_session_id,
    'title', v_title,
    'season_label', v_season_label,
    'initial_purse_per_team', v_setup_purse,
    'terminated_previous_sessions', v_terminated_count
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_create_and_start_session(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_create_and_start_session(TEXT, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Update `osl_draw_next_player` to filter main pools by `p.session_id`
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

  -- MAIN POOL DRAWS: pool_a, pool_b (session-isolated players)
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
    WHERE p.session_id = p_session_id
      AND p.pool = v_pool::player_pool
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

  -- POOL UNSOLD ROUNDS: pool_a_unsold, pool_b_unsold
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

REVOKE ALL ON FUNCTION osl_draw_next_player(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_draw_next_player(UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Update `osl_transition_stage` to count session-scoped players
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

  SELECT count(*) INTO v_remaining_pool_a
  FROM public.players p
  WHERE p.session_id = p_session_id
    AND p.pool = 'Pool A' AND p.is_captain = false AND p.is_retained = false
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
  WHERE p.session_id = p_session_id
    AND p.pool = 'Pool B' AND p.is_captain = false AND p.is_retained = false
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

REVOKE ALL ON FUNCTION osl_transition_stage(UUID, session_stage) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_transition_stage(UUID, session_stage) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Update `osl_emergency_remove_staged_players` to clear `staging_players`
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
    RAISE EXCEPTION 'Conflict: Cannot execute Emergency Reset while an active lot is on the auction block.';
  END IF;

  WITH deleted_staging AS (
    DELETE FROM public.staging_players
    RETURNING id, photo_path
  )
  SELECT
    count(*)::INT,
    coalesce(
      array_agg(ds.photo_path) FILTER (
        WHERE ds.photo_path IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.players p
            WHERE p.photo_path = ds.photo_path
          )
      ),
      ARRAY[]::TEXT[]
    )
  INTO v_deleted_count, v_photo_paths
  FROM deleted_staging ds;

  SELECT count(*) INTO v_preserved_count FROM public.players;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'emergency_staged_players_removed',
    auth.uid(),
    jsonb_build_object(
      'deleted_staged_count', v_deleted_count,
      'preserved_historical_players_count', v_preserved_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'deleted_count', v_deleted_count,
    'preserved_protected_count', v_preserved_count,
    'deleted_photo_paths', v_photo_paths
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_emergency_remove_staged_players() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_emergency_remove_staged_players() TO authenticated;
