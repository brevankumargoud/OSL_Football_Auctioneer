-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 019
-- File: database/migrations/019_team_logos_and_dynamic_teams.sql
-- Description:
--   1. Adds dedicated `logo_path TEXT NULL` and `is_active BOOLEAN NOT NULL DEFAULT true`
--      columns to `public.teams` (completely independent of `captain_photo_path`).
--   2. Creates `public.session_teams` to track per-session participating teams,
--      backfilling existing sessions safely without modifying historical records.
--   3. Updates `public.team_purse_balances` view to join through `session_teams`
--      and appends `logo_path` and `is_active` at the end for backward compatibility.
--   4. Adds admin-only SECURITY DEFINER RPCs:
--      - osl_update_team_logo(UUID, TEXT)
--      - osl_create_team(TEXT, TEXT, player_role, TEXT, TEXT)
--      - osl_remove_team(UUID, UUID)
--      - osl_restore_team(UUID, UUID)
--   5. Updates `osl_create_and_start_session` to use only active teams and record
--      them in `public.session_teams` (requiring at least 2 active teams).
--   6. Updates `osl_record_bid` and `osl_mark_lot_sold` to verify team membership
--      in `public.session_teams` for the lot's session.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Dedicated Team Logo & Active Flag on `public.teams`
-- ----------------------------------------------------------------------------
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS logo_path TEXT NULL,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

-- ----------------------------------------------------------------------------
-- 2. Session-Specific Team Participation: `public.session_teams`
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_teams (
  session_id UUID NOT NULL REFERENCES public.auction_sessions(id) ON DELETE CASCADE,
  team_id UUID NOT NULL REFERENCES public.teams(id) ON DELETE RESTRICT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (session_id, team_id)
);

CREATE INDEX IF NOT EXISTS idx_session_teams_session_id ON public.session_teams(session_id);
CREATE INDEX IF NOT EXISTS idx_session_teams_team_id ON public.session_teams(team_id);

ALTER TABLE public.session_teams ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.session_teams FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.session_teams TO anon, authenticated;

DROP POLICY IF EXISTS "Public read session teams" ON public.session_teams;
CREATE POLICY "Public read session teams"
ON public.session_teams FOR SELECT
TO anon, authenticated
USING (true);

-- Backward-compatible backfill:
-- For sessions with historical activity, record all teams referenced in that session.
-- For draft/setup or empty sessions, record all currently active teams.
INSERT INTO public.session_teams (session_id, team_id)
SELECT DISTINCT refs.session_id, refs.team_id
FROM (
  SELECT sm.session_id, sm.team_id FROM public.team_squad_members sm
  UNION
  SELECT pl.session_id, pl.team_id FROM public.purse_ledger pl
  UNION
  SELECT l.session_id, l.leading_team_id AS team_id FROM public.auction_lots l WHERE l.leading_team_id IS NOT NULL
  UNION
  SELECT l.session_id, l.winning_team_id AS team_id FROM public.auction_lots l WHERE l.winning_team_id IS NOT NULL
  UNION
  SELECT l.session_id, b.team_id FROM public.bids b JOIN public.auction_lots l ON l.id = b.lot_id
) refs
ON CONFLICT (session_id, team_id) DO NOTHING;

INSERT INTO public.session_teams (session_id, team_id)
SELECT s.id, t.id
FROM public.auction_sessions s
CROSS JOIN public.teams t
WHERE t.is_active = true
  AND NOT EXISTS (
    SELECT 1 FROM public.session_teams st WHERE st.session_id = s.id
  )
ON CONFLICT (session_id, team_id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. Update `team_purse_balances` View (Join through `session_teams`)
--    Appends `logo_path` and `is_active` at the end for backward compatibility.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW team_purse_balances
WITH (security_invoker = true)
AS
WITH session_team_rows AS (
  SELECT
    t.id AS team_id,
    t.name AS team_name,
    t.short_code,
    t.captain_name,
    t.captain_role,
    t.captain_photo_path,
    t.logo_path,
    t.is_active,
    coalesce(s.initial_purse_per_team, t.initial_purse) AS initial_purse,
    s.id AS session_id,
    s.season_label
  FROM public.session_teams st
  JOIN public.teams t ON t.id = st.team_id
  JOIN public.auction_sessions s ON s.id = st.session_id
),
financial_summary AS (
  SELECT
    team_id,
    session_id,
    coalesce(sum(CASE WHEN is_credit = false THEN amount ELSE 0 END), 0.00) AS total_debited,
    coalesce(sum(CASE WHEN is_credit = true AND transaction_type <> 'opening_balance' THEN amount ELSE 0 END), 0.00) AS total_credited
  FROM public.purse_ledger
  GROUP BY team_id, session_id
),
roster_summary AS (
  SELECT
    team_id,
    session_id,
    count(*) AS squad_count
  FROM public.team_squad_members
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
  st.captain_photo_path,
  st.logo_path,
  st.is_active
FROM session_team_rows st
LEFT JOIN financial_summary f ON st.team_id = f.team_id AND st.session_id = f.session_id
LEFT JOIN roster_summary r ON st.team_id = r.team_id AND st.session_id = r.session_id;

-- ----------------------------------------------------------------------------
-- 4. Admin-Only RPC: osl_update_team_logo(UUID, TEXT)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_update_team_logo(
  p_team_id UUID,
  p_logo_path TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_old_logo_path TEXT;
  v_can_delete_old BOOLEAN := false;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can manage team logos.';
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  v_old_logo_path := v_team.logo_path;

  UPDATE public.teams
  SET logo_path = p_logo_path,
      updated_at = clock_timestamp()
  WHERE id = p_team_id;

  IF v_old_logo_path IS NOT NULL AND v_old_logo_path IS DISTINCT FROM p_logo_path THEN
    SELECT NOT EXISTS (
      SELECT 1 FROM public.teams WHERE id <> p_team_id AND logo_path = v_old_logo_path
    ) INTO v_can_delete_old;
  END IF;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'team_logo_updated',
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'team_name', v_team.name,
      'old_logo_path', v_old_logo_path,
      'new_logo_path', p_logo_path
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', p_team_id,
    'old_logo_path', v_old_logo_path,
    'can_delete_old', v_can_delete_old,
    'logo_path', p_logo_path
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_update_team_logo(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_update_team_logo(UUID, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Admin-Only RPC: osl_create_team
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_create_team(
  p_name TEXT,
  p_captain_name TEXT,
  p_captain_role player_role,
  p_short_code TEXT DEFAULT NULL,
  p_logo_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_trimmed_name TEXT;
  v_trimmed_captain TEXT;
  v_short_code TEXT;
  v_initial_purse NUMERIC(12, 2);
  v_new_team_id UUID;
  v_draft_session RECORD;
  v_cap_player_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can add new teams.';
  END IF;

  v_trimmed_name := trim(both ' ' from coalesce(p_name, ''));
  v_trimmed_captain := trim(both ' ' from coalesce(p_captain_name, ''));

  IF length(v_trimmed_name) = 0 THEN
    RAISE EXCEPTION 'Validation Error: Team name cannot be empty.';
  END IF;

  IF length(v_trimmed_captain) = 0 THEN
    RAISE EXCEPTION 'Validation Error: Captain name cannot be empty.';
  END IF;

  IF p_captain_role IS NULL THEN
    RAISE EXCEPTION 'Validation Error: Captain role/position is required.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE lower(trim(both ' ' from name)) = lower(v_trimmed_name)
  ) THEN
    RAISE EXCEPTION 'Duplicate Team Name: A team named "%" already exists.', v_trimmed_name;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE is_active = true
      AND lower(trim(both ' ' from captain_name)) = lower(v_trimmed_captain)
  ) THEN
    RAISE EXCEPTION 'Duplicate Captain Conflict: Captain "%" is already assigned to another active team.', v_trimmed_captain;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.staging_players
    WHERE lower(trim(both ' ' from name)) = lower(v_trimmed_captain)
  ) THEN
    RAISE EXCEPTION 'Duplicate Name Conflict: "%" is already listed in the staged player roster.', v_trimmed_captain;
  END IF;

  v_short_code := upper(trim(both ' ' from coalesce(p_short_code, '')));
  IF length(v_short_code) = 0 THEN
    v_short_code := upper(substring(regexp_replace(v_trimmed_name, '[^a-zA-Z0-9]', '', 'g') FROM 1 FOR 3));
    IF length(v_short_code) = 0 THEN
      v_short_code := 'TM';
    END IF;
  END IF;

  -- Ensure unique short_code
  WHILE EXISTS (SELECT 1 FROM public.teams WHERE upper(short_code) = v_short_code) LOOP
    v_short_code := left(v_short_code, 3) || floor(random() * 9 + 1)::INT::TEXT;
  END LOOP;

  SELECT coalesce(initial_purse_per_team, 100000.00) INTO v_initial_purse
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_initial_purse := coalesce(v_initial_purse, 100000.00);

  INSERT INTO public.teams (
    name,
    short_code,
    captain_name,
    captain_role,
    logo_path,
    initial_purse,
    is_active
  ) VALUES (
    v_trimmed_name,
    v_short_code,
    v_trimmed_captain,
    p_captain_role,
    p_logo_path,
    v_initial_purse,
    true
  ) RETURNING id INTO v_new_team_id;

  -- Add new team to any non-started (draft/setup) session so Setup reflects it immediately
  FOR v_draft_session IN (
    SELECT id FROM public.auction_sessions WHERE status IN ('draft', 'setup')
  ) LOOP
    INSERT INTO public.session_teams (session_id, team_id)
    VALUES (v_draft_session.id, v_new_team_id)
    ON CONFLICT (session_id, team_id) DO NOTHING;

    INSERT INTO public.players (
      session_id, name, role, role_detail, pool, dept, is_captain, is_retained
    ) VALUES (
      v_draft_session.id,
      v_trimmed_captain,
      p_captain_role,
      format('%s (Captain)', p_captain_role),
      'Pool A',
      'Captain',
      true,
      false
    ) RETURNING id INTO v_cap_player_id;

    INSERT INTO public.team_squad_members (
      session_id, team_id, player_id, acquisition_type, lot_id, cost, assigned_at
    ) VALUES (
      v_draft_session.id, v_new_team_id, v_cap_player_id, 'captain', NULL, 0.00, clock_timestamp()
    ) ON CONFLICT (session_id, player_id) DO NOTHING;
  END LOOP;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'team_created',
    auth.uid(),
    jsonb_build_object(
      'team_id', v_new_team_id,
      'name', v_trimmed_name,
      'short_code', v_short_code,
      'captain_name', v_trimmed_captain,
      'captain_role', p_captain_role,
      'logo_path', p_logo_path
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', v_new_team_id,
    'name', v_trimmed_name,
    'short_code', v_short_code,
    'captain_name', v_trimmed_captain,
    'captain_role', p_captain_role,
    'logo_path', p_logo_path,
    'is_active', true
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_create_team(TEXT, TEXT, player_role, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_create_team(TEXT, TEXT, player_role, TEXT, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Admin-Only RPC: osl_remove_team (Safe Removal / Deactivation)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_remove_team(
  p_team_id UUID,
  p_session_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_active_count INT;
  v_has_live_session BOOLEAN;
  v_has_history BOOLEAN;
  v_has_captain_account BOOLEAN;
  v_action TEXT;
  v_deletable_logo_path TEXT := NULL;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can remove teams.';
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  -- Block removal if team participates in an active (live or paused) session
  SELECT EXISTS (
    SELECT 1
    FROM public.auction_sessions s
    JOIN public.session_teams st ON st.session_id = s.id
    WHERE st.team_id = p_team_id
      AND s.status IN ('live', 'paused')
  ) INTO v_has_live_session;

  IF v_has_live_session THEN
    RAISE EXCEPTION 'Removal blocked: "%" is participating in an active live/paused auction session. Stop or conclude the session before removing this team.', v_team.name;
  END IF;

  -- Enforce minimum viable participating team count (at least 2 active teams)
  SELECT count(*) INTO v_active_count
  FROM public.teams
  WHERE is_active = true;

  IF v_team.is_active AND v_active_count <= 2 THEN
    RAISE EXCEPTION 'Validation Error: At least 2 participating teams are required for an auction.';
  END IF;

  -- Check historical references (completed sessions, bids, lots, ledger, non-draft squads)
  SELECT (
    EXISTS (
      SELECT 1 FROM public.bids WHERE team_id = p_team_id
    )
    OR EXISTS (
      SELECT 1 FROM public.auction_lots
      WHERE winning_team_id = p_team_id OR leading_team_id = p_team_id
    )
    OR EXISTS (
      SELECT 1 FROM public.purse_ledger WHERE team_id = p_team_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.team_squad_members sm
      JOIN public.auction_sessions s ON s.id = sm.session_id
      WHERE sm.team_id = p_team_id
        AND s.status NOT IN ('draft', 'setup')
    )
  ) INTO v_has_history;

  SELECT EXISTS (
    SELECT 1 FROM public.app_captain_users WHERE team_id = p_team_id
  ) INTO v_has_captain_account;

  -- Remove from draft/setup session participation
  DELETE FROM public.team_squad_members sm
  USING public.auction_sessions s
  WHERE sm.session_id = s.id
    AND sm.team_id = p_team_id
    AND s.status IN ('draft', 'setup');

  DELETE FROM public.session_teams st
  USING public.auction_sessions s
  WHERE st.session_id = s.id
    AND st.team_id = p_team_id
    AND s.status IN ('draft', 'setup');

  IF v_has_history OR v_has_captain_account THEN
    -- Preserve historical team record via soft deactivation
    UPDATE public.teams
    SET is_active = false,
        updated_at = clock_timestamp()
    WHERE id = p_team_id;

    v_action := 'deactivated';
  ELSE
    -- Team has zero historical references: safe to delete completely
    IF v_team.logo_path IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.teams WHERE id <> p_team_id AND logo_path = v_team.logo_path
      ) THEN
        v_deletable_logo_path := v_team.logo_path;
      END IF;
    END IF;

    DELETE FROM public.session_teams WHERE team_id = p_team_id;
    DELETE FROM public.teams WHERE id = p_team_id;

    v_action := 'deleted';
  END IF;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    CASE WHEN v_action = 'deleted' THEN 'team_deleted' ELSE 'team_deactivated' END,
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'team_name', v_team.name,
      'action', v_action,
      'had_history', v_has_history
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', p_team_id,
    'team_name', v_team.name,
    'action', v_action,
    'had_history', v_has_history,
    'deleted_logo_path', v_deletable_logo_path
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_remove_team(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_remove_team(UUID, UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Admin-Only RPC: osl_restore_team (Reactivate for Upcoming Sessions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_restore_team(
  p_team_id UUID,
  p_session_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_draft_session RECORD;
  v_cap_player_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can restore teams.';
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE id <> p_team_id
      AND is_active = true
      AND lower(trim(both ' ' from captain_name)) = lower(trim(both ' ' from v_team.captain_name))
  ) THEN
    RAISE EXCEPTION 'Duplicate Captain Conflict: Captain "%" is already assigned to another active team.', v_team.captain_name;
  END IF;

  UPDATE public.teams
  SET is_active = true,
      updated_at = clock_timestamp()
  WHERE id = p_team_id;

  FOR v_draft_session IN (
    SELECT id FROM public.auction_sessions WHERE status IN ('draft', 'setup')
  ) LOOP
    INSERT INTO public.session_teams (session_id, team_id)
    VALUES (v_draft_session.id, p_team_id)
    ON CONFLICT (session_id, team_id) DO NOTHING;

    IF NOT EXISTS (
      SELECT 1 FROM public.team_squad_members
      WHERE session_id = v_draft_session.id
        AND team_id = p_team_id
        AND acquisition_type = 'captain'
    ) THEN
      INSERT INTO public.players (
        session_id, name, role, role_detail, pool, dept, photo_path, is_captain, is_retained
      ) VALUES (
        v_draft_session.id,
        v_team.captain_name,
        v_team.captain_role,
        format('%s (Captain)', v_team.captain_role),
        'Pool A',
        'Captain',
        v_team.captain_photo_path,
        true,
        false
      ) RETURNING id INTO v_cap_player_id;

      INSERT INTO public.team_squad_members (
        session_id, team_id, player_id, acquisition_type, lot_id, cost, assigned_at
      ) VALUES (
        v_draft_session.id, p_team_id, v_cap_player_id, 'captain', NULL, 0.00, clock_timestamp()
      ) ON CONFLICT (session_id, player_id) DO NOTHING;
    END IF;
  END LOOP;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'team_restored',
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'team_name', v_team.name
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', p_team_id,
    'team_name', v_team.name,
    'is_active', true
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_restore_team(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_restore_team(UUID, UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 8. Update `osl_create_and_start_session` to Use Only Active Teams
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
  v_active_team_count INT;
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

  SELECT count(*) INTO v_active_team_count
  FROM public.teams
  WHERE is_active = true;

  IF v_active_team_count < 2 THEN
    RAISE EXCEPTION 'Cannot start new session: At least 2 participating teams are required.';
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
    ON t.is_active = true
   AND lower(trim(both ' ' from sp.name)) = lower(trim(both ' ' from t.captain_name))
  LIMIT 1;

  IF v_conflict_name IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate Name Conflict: Player "%" is also assigned as a team captain. Please use unique names.', v_conflict_name;
  END IF;

  SELECT t1.captain_name INTO v_conflict_name
  FROM public.teams t1
  JOIN public.teams t2
    ON t1.id <> t2.id
   AND t1.is_active = true
   AND t2.is_active = true
   AND lower(trim(both ' ' from t1.captain_name)) = lower(trim(both ' ' from t2.captain_name))
  LIMIT 1;

  IF v_conflict_name IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate Captain Conflict: Captain "%" is assigned to more than one active team. Please assign unique captains.', v_conflict_name;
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

  -- Record participating teams for this session explicitly
  INSERT INTO public.session_teams (session_id, team_id)
  SELECT v_new_session_id, t.id
  FROM public.teams t
  WHERE t.is_active = true
  ON CONFLICT (session_id, team_id) DO NOTHING;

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

  FOR v_team_rec IN (SELECT * FROM public.teams WHERE is_active = true) LOOP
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
      'participating_team_count', v_active_team_count,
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
    'participating_team_count', v_active_team_count,
    'terminated_previous_count', v_terminated_count
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_create_and_start_session(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_create_and_start_session(TEXT, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Enforce `session_teams` Membership in `osl_record_bid`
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

  -- Verify team is participating in this auction session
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
-- 10. Enforce `session_teams` Membership in `osl_mark_lot_sold`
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

  -- Verify winning team is participating in this auction session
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
    'winning_team', v_team.name,
    'final_price', p_final_price
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) TO authenticated;
