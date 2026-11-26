-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 010 (Complete Auction Data Wipe)
-- File: database/migrations/010_complete_auction_reset.sql
-- Description:
--   1. Replaces global `uq_players_name_ci` with session-scoped
--      `uq_players_session_name_ci` and `uq_staging_players_name_ci` so
--      repeated sessions can re-use player names cleanly.
--   2. Updates `osl_create_and_start_session` to auto-provision captain rows
--      in `public.players` when starting from a freshly reset team setup.
--   3. Adds `osl_reset_entire_auction_data()` atomic RPC to completely wipe
--      all auction sessions, lots, bids, squad memberships, purse ledger
--      entries, audit events, staged players, and session players, reset the
--      5 team slots and global setup purse to clean defaults, seed a single
--      fresh 'draft' session with default pool configurations, and return all
--      obsolete Storage `photo_path` values for cleanup.
--   4. Strictly preserves `app_admin_users`, `auth.users`, schema, triggers,
--      RLS policies, functions, and Storage bucket configuration.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Session-Scoped Player Name Uniqueness (for repeated sessions)
-- ----------------------------------------------------------------------------
DROP INDEX IF EXISTS public.uq_players_name_ci;

CREATE UNIQUE INDEX IF NOT EXISTS uq_players_session_name_ci
  ON public.players (session_id, lower(trim(both ' ' from name)))
  WHERE session_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_staging_players_name_ci
  ON public.staging_players (lower(trim(both ' ' from name)));

-- ----------------------------------------------------------------------------
-- 2. Ensure `osl_create_and_start_session` provisions captains cleanly after reset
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
    RAISE EXCEPTION 'Cannot start new session: No staged players found in Pool A or Pool B.';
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

  -- Clone staging_players into fresh session-specific public.players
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

  -- Copy pool configurations from latest previous session (or seed defaults)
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

  -- Provision fresh session-scoped captain rows and assign at ₹0
  FOR v_team_rec IN SELECT * FROM public.teams LOOP
    IF trim(coalesce(v_team_rec.captain_name, '')) <> '' THEN
      SELECT id INTO v_cap_player_id
      FROM public.players
      WHERE session_id = v_new_session_id
        AND is_captain = true
        AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_team_rec.captain_name))
      LIMIT 1;

      IF v_cap_player_id IS NULL THEN
        INSERT INTO public.players (
          id,
          session_id,
          name,
          role,
          role_detail,
          pool,
          is_captain,
          is_retained,
          created_at,
          updated_at
        ) VALUES (
          gen_random_uuid(),
          v_new_session_id,
          trim(both ' ' from v_team_rec.captain_name),
          v_team_rec.captain_role,
          format('%s (Captain)', v_team_rec.captain_role),
          'Pool A',
          true,
          false,
          clock_timestamp(),
          clock_timestamp()
        ) RETURNING id INTO v_cap_player_id;
      END IF;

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

  -- Carry forward retained players from the most recent previous session
  IF v_prev_session.id IS NOT NULL THEN
    FOR v_ret_rec IN (
      SELECT sm.team_id, p.name, p.role, p.role_detail, p.pool, p.dept, p.photo_url, p.photo_path, p.notes
      FROM public.team_squad_members sm
      JOIN public.players p ON p.id = sm.player_id
      WHERE sm.session_id = v_prev_session.id
        AND sm.acquisition_type = 'retained'
    ) LOOP
      INSERT INTO public.players (
        id,
        session_id,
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
      ) VALUES (
        gen_random_uuid(),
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
        true,
        clock_timestamp(),
        clock_timestamp()
      ) RETURNING id INTO v_new_ret_player_id;

      INSERT INTO public.team_squad_members (
        session_id, team_id, player_id, acquisition_type, cost, assigned_at
      ) VALUES (
        v_new_session_id, v_ret_rec.team_id, v_new_ret_player_id, 'retained', 0.00, clock_timestamp()
      ) ON CONFLICT (session_id, player_id) DO NOTHING;

      INSERT INTO public.purse_ledger (
        session_id, team_id, transaction_type, amount, is_credit, player_id, description
      ) VALUES (
        v_new_session_id, v_ret_rec.team_id, 'retention_allocation', 0.00, false, v_new_ret_player_id,
        format('Retained assignment: %s (₹0 against purse)', v_ret_rec.name)
      );
    END LOOP;
  END IF;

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
-- 3. Complete Auction Data Wipe RPC: `osl_reset_entire_auction_data`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_reset_entire_auction_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_photo_paths TEXT[];
  v_fresh_session_id UUID;
  v_team_ids UUID[];
  v_idx INT;
BEGIN
  -- 1. Strict administrator authorization check
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can execute a complete auction data reset.';
  END IF;

  -- 2. Collect all photo_path references before wiping players & staging_players
  SELECT coalesce(
    array_agg(DISTINCT p.photo_path) FILTER (
      WHERE p.photo_path IS NOT NULL AND trim(both ' ' from p.photo_path) <> ''
    ),
    ARRAY[]::TEXT[]
  )
  INTO v_photo_paths
  FROM (
    SELECT photo_path FROM public.players
    UNION ALL
    SELECT photo_path FROM public.staging_players
  ) p;

  -- 3. Delete all auction-related data in explicit foreign-key-safe order
  --    (Never touches app_admin_users, auth.users, schema, or functions)
  UPDATE public.auction_sessions
  SET active_lot_id = NULL;

  DELETE FROM public.bids;
  DELETE FROM public.purse_ledger;
  DELETE FROM public.team_squad_members;
  DELETE FROM public.auction_lots;
  DELETE FROM public.pool_configurations;
  DELETE FROM public.players;
  DELETE FROM public.staging_players;
  DELETE FROM public.auction_sessions;
  DELETE FROM public.audit_events;

  -- 4. Reset structural 5-team slots to clean, unconfigured defaults
  --    Temporarily rename existing rows to avoid unique-constraint collisions
  UPDATE public.teams
  SET name = '__reset_' || id::TEXT,
      short_code = '__R_' || substr(id::TEXT, 1, 8);

  SELECT coalesce(array_agg(id ORDER BY created_at ASC, id ASC), ARRAY[]::UUID[])
  INTO v_team_ids
  FROM public.teams;

  -- Remove any surplus rows beyond 5
  IF array_length(v_team_ids, 1) IS NOT NULL AND array_length(v_team_ids, 1) > 5 THEN
    DELETE FROM public.teams
    WHERE id = ANY(v_team_ids[6:array_length(v_team_ids, 1)]);
    v_team_ids := v_team_ids[1:5];
  END IF;

  FOR v_idx IN 1..5 LOOP
    IF array_length(v_team_ids, 1) IS NOT NULL AND v_idx <= array_length(v_team_ids, 1) THEN
      UPDATE public.teams
      SET name = format('Team %s', v_idx),
          short_code = format('TM%s', v_idx),
          captain_name = format('TBD (Team %s)', v_idx),
          captain_role = 'Forward'::player_role,
          initial_purse = 100000.00,
          updated_at = clock_timestamp()
      WHERE id = v_team_ids[v_idx];
    ELSE
      INSERT INTO public.teams (
        id, name, short_code, captain_name, captain_role, initial_purse, created_at, updated_at
      ) VALUES (
        gen_random_uuid(),
        format('Team %s', v_idx),
        format('TM%s', v_idx),
        format('TBD (Team %s)', v_idx),
        'Forward'::player_role,
        100000.00,
        clock_timestamp(),
        clock_timestamp()
      );
    END IF;
  END LOOP;

  -- 5. Reset global setup purse configuration to default (₹1,00,000)
  INSERT INTO public.auction_setup_settings (id, initial_purse_per_team, updated_at)
  VALUES ('default', 100000.00, clock_timestamp())
  ON CONFLICT (id) DO UPDATE SET
    initial_purse_per_team = 100000.00,
    updated_at = clock_timestamp();

  -- 6. Seed one clean 'draft' session with default pool configurations
  INSERT INTO public.auction_sessions (
    id,
    season_label,
    title,
    status,
    active_stage,
    active_lot_id,
    is_live_started,
    initial_purse_per_team,
    created_at,
    updated_at
  ) VALUES (
    gen_random_uuid(),
    '2025-26 Season',
    'OSL Auction Session #1',
    'draft',
    'pool_a',
    NULL,
    false,
    100000.00,
    clock_timestamp(),
    clock_timestamp()
  ) RETURNING id INTO v_fresh_session_id;

  INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
  VALUES
    (v_fresh_session_id, 'Pool A', 8000.00, 500.00),
    (v_fresh_session_id, 'Pool B', 4000.00, 500.00),
    (v_fresh_session_id, 'Unsold Final', 4000.00, 500.00);

  RETURN jsonb_build_object(
    'status', 'success',
    'fresh_session_id', v_fresh_session_id,
    'teams_reset_count', 5,
    'deleted_photo_paths', v_photo_paths
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_reset_entire_auction_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_reset_entire_auction_data() TO authenticated;
