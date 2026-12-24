-- ============================================================================
-- OSL AUCTIONEER // Database Migration 026
-- File: database/migrations/026_fix_team_creation_and_session_scoped_uniqueness.sql
-- Description:
--   Fixes two bugs in the team creation & management flow introduced after
--   Migration 019 and Migration 024:
--
--   1. Bug 1 — Team creation / restoration fails with misleading
--      "null value in column" error:
--      Migration 024 added NOT NULL snapshot columns (`team_name`, `short_code`,
--      `captain_name`, `captain_role`) to `public.session_teams`, but did not
--      update `osl_create_team` or `osl_restore_team`. When inserting a team
--      into a draft/setup session, both RPCs omitted those columns, causing
--      PostgreSQL to raise `null value in column "team_name" of relation
--      "session_teams" violates not-null constraint`.
--      Fix: Populate all snapshot columns (`team_name`, `short_code`,
--      `captain_name`, `captain_role`, `captain_photo_path`, `logo_path`) in
--      both `osl_create_team` and `osl_restore_team`.
--
--   2. Bug 2 — Deleted/historical teams block creating a team with the same
--      name in a new session:
--      `public.teams` enforced global UNIQUE constraints `uq_teams_name` and
--      `uq_teams_short_code` across all historical rows (including soft-deleted
--      teams where `is_active = false`). In addition, `osl_create_team` and
--      `osl_update_team` checked duplicate team names (and short codes) across
--      ALL rows in `public.teams` without filtering `is_active = true`.
--      Fix:
--        - Drop global `uq_teams_name` and `uq_teams_short_code` constraints.
--        - Add active-scoped partial unique indexes:
--            * `uq_teams_active_name_ci` on `public.teams (lower(trim(both ' ' from name))) WHERE is_active = true`
--            * `uq_teams_active_short_code_ci` on `public.teams (upper(trim(both ' ' from short_code))) WHERE is_active = true`
--        - Add session-scoped unique index on `public.session_teams`:
--            * `uq_session_teams_session_name_ci` on `public.session_teams (session_id, lower(trim(both ' ' from team_name)))`
--        - Scope duplicate team-name and short-code checks inside
--          `osl_create_team`, `osl_update_team`, and `osl_restore_team` strictly
--          to active/upcoming teams (`is_active = true`), preserving historical
--          team records and session snapshot isolation untouched.
--
-- Safety:
--   - Non-destructive to all existing sessions, bids, lots, squads, ledger,
--     and historical inactive team records.
--   - Idempotent: safe to re-run if needed.
--   - Intended for manual execution in the Supabase SQL Editor.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Replace Global Team Uniqueness with Active / Session-Scoped Indexes
-- ----------------------------------------------------------------------------
ALTER TABLE public.teams
  DROP CONSTRAINT IF EXISTS uq_teams_name,
  DROP CONSTRAINT IF EXISTS uq_teams_short_code;

-- Active upcoming teams must have unique names (case-insensitive, trimmed)
CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_active_name_ci
  ON public.teams (lower(trim(both ' ' from name)))
  WHERE is_active = true;

-- Active upcoming teams must have unique short codes (case-insensitive, trimmed)
CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_active_short_code_ci
  ON public.teams (upper(trim(both ' ' from short_code)))
  WHERE is_active = true;

-- Participating teams within any single auction session must have unique names
CREATE UNIQUE INDEX IF NOT EXISTS uq_session_teams_session_name_ci
  ON public.session_teams (session_id, lower(trim(both ' ' from team_name)));

-- ----------------------------------------------------------------------------
-- 2. Update `osl_create_team`:
--    - Active-scoped duplicate team name & short code checks
--    - Full snapshot columns when inserting into `public.session_teams`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_create_team(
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

  -- Check duplicate team name only among active/upcoming teams (not historical/deleted teams)
  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE is_active = true
      AND lower(trim(both ' ' from name)) = lower(v_trimmed_name)
  ) THEN
    RAISE EXCEPTION 'Duplicate Team Name: A team named "%" already exists in the current auction setup.', v_trimmed_name;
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

  -- Also verify no active draft/setup session already contains a team with this name
  IF EXISTS (
    SELECT 1
    FROM public.session_teams st
    JOIN public.auction_sessions s ON s.id = st.session_id
    WHERE s.status IN ('draft', 'setup')
      AND lower(trim(both ' ' from st.team_name)) = lower(v_trimmed_name)
  ) THEN
    RAISE EXCEPTION 'Duplicate Team Name: A team named "%" already exists in the current session.', v_trimmed_name;
  END IF;

  v_short_code := upper(trim(both ' ' from coalesce(p_short_code, '')));
  IF length(v_short_code) = 0 THEN
    v_short_code := upper(substring(regexp_replace(v_trimmed_name, '[^a-zA-Z0-9]', '', 'g') FROM 1 FOR 3));
    IF length(v_short_code) = 0 THEN
      v_short_code := 'TM';
    END IF;
  END IF;

  -- Ensure unique short_code among active/upcoming teams only
  WHILE EXISTS (
    SELECT 1 FROM public.teams
    WHERE is_active = true
      AND upper(trim(both ' ' from short_code)) = v_short_code
  ) LOOP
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

  -- Add new team (with full snapshot columns) to any non-started (draft/setup) session
  FOR v_draft_session IN (
    SELECT id FROM public.auction_sessions WHERE status IN ('draft', 'setup')
  ) LOOP
    INSERT INTO public.session_teams (
      session_id,
      team_id,
      team_name,
      short_code,
      captain_name,
      captain_role,
      captain_photo_path,
      logo_path
    ) VALUES (
      v_draft_session.id,
      v_new_team_id,
      v_trimmed_name,
      v_short_code,
      v_trimmed_captain,
      p_captain_role,
      NULL,
      p_logo_path
    ) ON CONFLICT (session_id, team_id) DO NOTHING;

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

REVOKE ALL ON FUNCTION public.osl_create_team(TEXT, TEXT, player_role, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_create_team(TEXT, TEXT, player_role, TEXT, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Update `osl_update_team`:
--    - Active-scoped duplicate team name check (allows reusing historical names)
--    - Keep draft/setup `session_teams` snapshot aligned on rename/edit
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_update_team(
  p_team_id UUID,
  p_name TEXT,
  p_captain_name TEXT,
  p_captain_role player_role
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_old_name TEXT;
  v_trimmed_name TEXT;
  v_trimmed_captain TEXT;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can modify team details.';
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

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team with ID % not found.', p_team_id;
  END IF;

  v_old_name := v_team.name;

  -- Check duplicate team name only among active/upcoming teams
  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE id <> p_team_id
      AND is_active = true
      AND lower(trim(both ' ' from name)) = lower(v_trimmed_name)
  ) THEN
    RAISE EXCEPTION 'Duplicate Team Name: Another franchise is already registered as "%".', v_trimmed_name;
  END IF;

  UPDATE public.teams
  SET name = v_trimmed_name,
      captain_name = v_trimmed_captain,
      captain_role = p_captain_role,
      updated_at = clock_timestamp()
  WHERE id = p_team_id;

  -- Keep draft/setup session snapshots in sync (never mutate live/paused/completed snapshots)
  UPDATE public.session_teams st
  SET team_name = v_trimmed_name,
      captain_name = v_trimmed_captain,
      captain_role = p_captain_role
  FROM public.auction_sessions s
  WHERE st.session_id = s.id
    AND st.team_id = p_team_id
    AND s.status IN ('draft', 'setup');

  UPDATE public.players p
  SET name = v_trimmed_captain,
      role = p_captain_role,
      updated_at = clock_timestamp()
  FROM public.team_squad_members sm
  JOIN public.auction_sessions s ON s.id = sm.session_id
  WHERE sm.player_id = p.id
    AND sm.team_id = p_team_id
    AND sm.acquisition_type = 'captain'
    AND s.status IN ('draft', 'setup');

  INSERT INTO public.audit_events (
    session_id,
    event_type,
    actor_id,
    details
  ) VALUES (
    NULL,
    'team_updated',
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'old_name', v_old_name,
      'new_name', v_trimmed_name,
      'old_captain', v_team.captain_name,
      'new_captain', v_trimmed_captain,
      'old_role', v_team.captain_role,
      'new_role', p_captain_role
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', p_team_id,
    'name', v_trimmed_name,
    'captain_name', v_trimmed_captain,
    'captain_role', p_captain_role
  );
END;
$$;

REVOKE ALL ON FUNCTION public.osl_update_team(UUID, TEXT, TEXT, player_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_update_team(UUID, TEXT, TEXT, player_role) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Update `osl_restore_team`:
--    - Active-scoped duplicate team name check before reactivation
--    - Full snapshot columns when inserting into `public.session_teams`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_restore_team(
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
      AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_team.name))
  ) THEN
    RAISE EXCEPTION 'Duplicate Team Name Conflict: An active team named "%" already exists in the current auction setup.', v_team.name;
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
    INSERT INTO public.session_teams (
      session_id,
      team_id,
      team_name,
      short_code,
      captain_name,
      captain_role,
      captain_photo_path,
      logo_path
    ) VALUES (
      v_draft_session.id,
      p_team_id,
      v_team.name,
      v_team.short_code,
      v_team.captain_name,
      v_team.captain_role,
      v_team.captain_photo_path,
      v_team.logo_path
    ) ON CONFLICT (session_id, team_id) DO NOTHING;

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

REVOKE ALL ON FUNCTION public.osl_restore_team(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_restore_team(UUID, UUID) TO authenticated;
