-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 018
-- File: database/migrations/018_captain_auth_and_photos.sql
-- Description:
--   1. Creates `public.app_captain_users` to bind Supabase Auth captain
--      accounts permanently to their respective franchise (`team_id`) with
--      strict RLS and no direct client write access.
--   2. Adds `get_my_captain_profile()` SECURITY DEFINER RPC for trusted
--      server/client resolution of captain role and team association.
--   3. Adds `captain_photo_path TEXT` to `public.teams` and exposes it at the
--      end of `public.team_purse_balances`.
--   4. Adds `osl_update_team_captain_photo(UUID, TEXT)` admin-only RPC and
--      updates `osl_create_and_start_session` to carry over captain photos.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Captain Account Registry: public.app_captain_users
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_captain_users (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  team_id UUID NOT NULL UNIQUE REFERENCES public.teams(id) ON DELETE RESTRICT,
  email TEXT NOT NULL UNIQUE,
  captain_name TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.app_captain_users ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_captain_users FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.app_captain_users TO authenticated;

DROP POLICY IF EXISTS "Captains read own profile or admin reads all" ON public.app_captain_users;
CREATE POLICY "Captains read own profile or admin reads all"
ON public.app_captain_users FOR SELECT
TO authenticated
USING (user_id = auth.uid() OR public.is_auction_admin());

-- ----------------------------------------------------------------------------
-- 2. RPC: get_my_captain_profile()
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_my_captain_profile()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_rec RECORD;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('is_captain', false);
  END IF;

  -- Administrators never resolve as captain accounts
  IF public.is_auction_admin() THEN
    RETURN jsonb_build_object('is_captain', false);
  END IF;

  SELECT
    c.user_id,
    c.team_id,
    c.email,
    t.name AS team_name,
    t.captain_name
  INTO v_rec
  FROM public.app_captain_users c
  JOIN public.teams t ON t.id = c.team_id
  WHERE c.user_id = v_uid
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('is_captain', false);
  END IF;

  RETURN jsonb_build_object(
    'is_captain', true,
    'user_id', v_rec.user_id,
    'team_id', v_rec.team_id,
    'team_name', v_rec.team_name,
    'captain_name', v_rec.captain_name,
    'email', v_rec.email
  );
END;
$$;

REVOKE ALL ON FUNCTION get_my_captain_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_my_captain_profile() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Captain Photograph Column on `public.teams` & `team_purse_balances` View
-- ----------------------------------------------------------------------------
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS captain_photo_path TEXT NULL;

CREATE OR REPLACE VIEW team_purse_balances
WITH (security_invoker = true)
AS
WITH session_teams AS (
  SELECT
    t.id AS team_id,
    t.name AS team_name,
    t.short_code,
    t.captain_name,
    t.captain_role,
    t.captain_photo_path,
    coalesce(s.initial_purse_per_team, t.initial_purse) AS initial_purse,
    s.id AS session_id,
    s.season_label
  FROM teams t
  CROSS JOIN auction_sessions s
),
financial_summary AS (
  SELECT
    team_id,
    session_id,
    coalesce(sum(CASE WHEN is_credit = false THEN amount ELSE 0 END), 0.00) AS total_debited,
    coalesce(sum(CASE WHEN is_credit = true AND transaction_type <> 'opening_balance' THEN amount ELSE 0 END), 0.00) AS total_credited
  FROM purse_ledger
  GROUP BY team_id, session_id
),
roster_summary AS (
  SELECT
    team_id,
    session_id,
    count(*) AS squad_count
  FROM team_squad_members
  GROUP BY team_id, session_id
)
SELECT
  st.team_id,
  st.team_name,
  st.short_code,
  st.captain_name,
  st.captain_role,
  st.session_id,
  st.season_label,
  st.initial_purse,
  coalesce(f.total_debited, 0.00) AS spent_purse,
  (st.initial_purse + coalesce(f.total_credited, 0.00) - coalesce(f.total_debited, 0.00)) AS remaining_purse,
  coalesce(r.squad_count, 0) AS squad_count,
  CASE
    WHEN (st.initial_purse + coalesce(f.total_credited, 0.00) - coalesce(f.total_debited, 0.00)) >= 0 THEN true
    ELSE false
  END AS is_purse_valid,
  st.captain_photo_path
FROM session_teams st
LEFT JOIN financial_summary f ON st.team_id = f.team_id AND st.session_id = f.session_id
LEFT JOIN roster_summary r ON st.team_id = r.team_id AND st.session_id = r.session_id;

-- ----------------------------------------------------------------------------
-- 4. Admin-Only RPC: osl_update_team_captain_photo(UUID, TEXT)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_update_team_captain_photo(
  p_team_id UUID,
  p_captain_photo_path TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_old_path TEXT;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can manage captain photographs.';
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  v_old_path := v_team.captain_photo_path;

  UPDATE public.teams
  SET captain_photo_path = p_captain_photo_path,
      updated_at = clock_timestamp()
  WHERE id = p_team_id;

  -- Keep captain player records synchronized for non-completed sessions
  UPDATE public.players p
  SET photo_path = p_captain_photo_path,
      photo_url = NULL,
      updated_at = clock_timestamp()
  FROM public.team_squad_members sm
  JOIN public.auction_sessions s ON s.id = sm.session_id
  WHERE sm.player_id = p.id
    AND sm.team_id = p_team_id
    AND sm.acquisition_type = 'captain'
    AND s.status IN ('draft', 'setup', 'live', 'paused');

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'team_captain_photo_updated',
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'team_name', v_team.name,
      'old_photo_path', v_old_path,
      'new_photo_path', p_captain_photo_path
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', p_team_id,
    'old_photo_path', v_old_path,
    'captain_photo_path', p_captain_photo_path
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_update_team_captain_photo(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_update_team_captain_photo(UUID, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Carry Over Captain Photograph in `osl_create_and_start_session`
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
  v_cap_photo_path TEXT;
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
    v_cap_photo_path := v_team_rec.captain_photo_path;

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
      v_cap_photo_path := coalesce(v_team_rec.captain_photo_path, v_ret_rec.photo_path);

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
        CASE WHEN v_cap_photo_path IS NOT NULL THEN NULL ELSE v_ret_rec.photo_url END,
        v_cap_photo_path,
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
        session_id, name, role, role_detail, pool, dept, photo_path, is_captain, is_retained
      ) VALUES (
        v_new_session_id,
        v_team_rec.captain_name,
        v_team_rec.captain_role,
        format('%s (Captain)', v_team_rec.captain_role),
        'Pool A',
        'Captain',
        v_cap_photo_path,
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
