-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 017
-- File: database/migrations/017_setup_squad_composition.sql
-- Description:
--   1. Adds `min_squad_size`, `min_pool_a_players`, and `min_pool_b_players`
--      columns and integrity constraints to `public.auction_setup_settings`
--      so squad composition can be configured independently of any completed
--      or active session.
--   2. Adds `osl_save_setup_squad_composition` admin RPC to persist setup-level
--      squad composition for the next auction without modifying historical
--      completed sessions.
--   3. Updates `osl_update_squad_composition` to also sync `auction_setup_settings`
--      when updating a non-completed session.
--   4. Updates `osl_create_and_start_session` to read squad composition
--      settings from `public.auction_setup_settings` when starting a new
--      session.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Setup-Level Squad Composition Columns on `auction_setup_settings`
-- ----------------------------------------------------------------------------
ALTER TABLE public.auction_setup_settings
  ADD COLUMN IF NOT EXISTS min_squad_size INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS min_pool_a_players INT NULL,
  ADD COLUMN IF NOT EXISTS min_pool_b_players INT NOT NULL DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE public.auction_setup_settings
    ADD CONSTRAINT chk_setup_min_squad_size_positive CHECK (min_squad_size > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.auction_setup_settings
    ADD CONSTRAINT chk_setup_min_pool_a_non_negative CHECK (
      min_pool_a_players IS NULL OR min_pool_a_players >= 0
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.auction_setup_settings
    ADD CONSTRAINT chk_setup_min_pool_b_non_negative CHECK (min_pool_b_players >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.auction_setup_settings
    ADD CONSTRAINT chk_setup_pool_mins_within_squad CHECK (
      min_pool_a_players IS NULL OR (min_pool_a_players + min_pool_b_players <= min_squad_size)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Save Setup-Level Squad Composition RPC: osl_save_setup_squad_composition
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_save_setup_squad_composition(
  p_min_squad_size INT,
  p_min_pool_a_players INT,
  p_min_pool_b_players INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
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

  INSERT INTO public.auction_setup_settings (
    id,
    min_squad_size,
    min_pool_a_players,
    min_pool_b_players,
    updated_at
  ) VALUES (
    'default',
    p_min_squad_size,
    p_min_pool_a_players,
    p_min_pool_b_players,
    clock_timestamp()
  )
  ON CONFLICT (id) DO UPDATE
  SET min_squad_size = EXCLUDED.min_squad_size,
      min_pool_a_players = EXCLUDED.min_pool_a_players,
      min_pool_b_players = EXCLUDED.min_pool_b_players,
      updated_at = clock_timestamp();

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'setup_squad_composition_updated',
    auth.uid(),
    jsonb_build_object(
      'min_squad_size', p_min_squad_size,
      'min_pool_a_players', p_min_pool_a_players,
      'min_pool_b_players', p_min_pool_b_players
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'min_squad_size', p_min_squad_size,
    'min_pool_a_players', p_min_pool_a_players,
    'min_pool_b_players', p_min_pool_b_players
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_save_setup_squad_composition(INT, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_save_setup_squad_composition(INT, INT, INT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Sync `auction_setup_settings` inside `osl_update_squad_composition`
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

  INSERT INTO public.auction_setup_settings (
    id,
    min_squad_size,
    min_pool_a_players,
    min_pool_b_players,
    updated_at
  ) VALUES (
    'default',
    p_min_squad_size,
    p_min_pool_a_players,
    p_min_pool_b_players,
    clock_timestamp()
  )
  ON CONFLICT (id) DO UPDATE
  SET min_squad_size = EXCLUDED.min_squad_size,
      min_pool_a_players = EXCLUDED.min_pool_a_players,
      min_pool_b_players = EXCLUDED.min_pool_b_players,
      updated_at = clock_timestamp();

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
-- 4. Apply `auction_setup_settings` Squad Composition in `osl_create_and_start_session`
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
  v_setup_rec RECORD;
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

  SELECT
    initial_purse_per_team,
    min_squad_size,
    min_pool_a_players,
    min_pool_b_players
  INTO v_setup_rec
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_rec.initial_purse_per_team, 100000.00);
  v_min_squad_size := coalesce(v_setup_rec.min_squad_size, 1);
  v_min_pool_a := v_setup_rec.min_pool_a_players;
  v_min_pool_b := coalesce(v_setup_rec.min_pool_b_players, 0);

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
