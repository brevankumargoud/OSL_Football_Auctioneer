-- ============================================================================
-- OSL AUCTIONEER // Database Migration 024
-- File: database/migrations/024_session_snapshot_isolation.sql
-- Description:
--   Introduces true database-level isolation between Upcoming Auction Setup
--   and Active / Historical Auction Sessions:
--
--   1. Adds immutable team snapshot columns to `public.session_teams`:
--        team_name, short_code, captain_name, captain_role,
--        captain_photo_path, logo_path
--      Backfills all existing rows from `public.teams` so historical and
--      currently active sessions preserve their exact team identity.
--   2. Updates `public.team_purse_balances` view to read team identity
--      strictly from `public.session_teams` snapshot columns (never from
--      mutable `public.teams` columns).
--   3. Adds upcoming setup pool configuration defaults to
--      `public.auction_setup_settings`:
--        pool_a_base_price, pool_a_min_increment,
--        pool_b_base_price, pool_b_min_increment
--      Backfills from the latest session's `pool_configurations` when present.
--   4. Updates `osl_remove_team` so removing a team from upcoming setup is
--      allowed even if that team participates in a live/paused session
--      (since active sessions own immutable snapshots in `session_teams`).
--      Preserves historical/active records via `is_active = false` and never
--      marks a logo safe to delete while referenced by any `session_teams` row.
--   5. Updates `osl_update_team_logo` so old logo files still referenced by
--      any `session_teams` snapshot are never deleted from storage.
--   6. Updates `osl_create_and_start_session` to atomically snapshot:
--        - Setup settings (purse, squad rules, exact Pool A, pool prices)
--        - All active upcoming teams into `public.session_teams`
--        - All staged players into session-scoped `public.players`
--        - Captains and retained players
--      Any failure rolls back the entire transaction cleanly.
--
-- Safety:
--   - Non-destructive to all existing sessions, bids, lots, squads, and ledger.
--   - Idempotent: safe to re-run if needed.
--   - Prepare for manual execution in Supabase SQL Editor.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Immutable Team Snapshot Columns on `public.session_teams`
-- ----------------------------------------------------------------------------
ALTER TABLE public.session_teams
  ADD COLUMN IF NOT EXISTS team_name TEXT,
  ADD COLUMN IF NOT EXISTS short_code TEXT,
  ADD COLUMN IF NOT EXISTS captain_name TEXT,
  ADD COLUMN IF NOT EXISTS captain_role player_role,
  ADD COLUMN IF NOT EXISTS captain_photo_path TEXT,
  ADD COLUMN IF NOT EXISTS logo_path TEXT;

-- Backfill existing session_teams rows from current teams records
UPDATE public.session_teams st
SET
  team_name = coalesce(st.team_name, t.name),
  short_code = coalesce(st.short_code, t.short_code),
  captain_name = coalesce(st.captain_name, t.captain_name),
  captain_role = coalesce(st.captain_role, t.captain_role),
  captain_photo_path = coalesce(st.captain_photo_path, t.captain_photo_path),
  logo_path = coalesce(st.logo_path, t.logo_path)
FROM public.teams t
WHERE t.id = st.team_id
  AND (
    st.team_name IS NULL
    OR st.short_code IS NULL
    OR st.captain_name IS NULL
    OR st.captain_role IS NULL
  );

-- Enforce NOT NULL on required snapshot identity fields after backfill
ALTER TABLE public.session_teams
  ALTER COLUMN team_name SET NOT NULL,
  ALTER COLUMN short_code SET NOT NULL,
  ALTER COLUMN captain_name SET NOT NULL,
  ALTER COLUMN captain_role SET NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Update `team_purse_balances` View to Read Strictly from Session Snapshots
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.team_purse_balances
WITH (security_invoker = true)
AS
WITH session_team_rows AS (
  SELECT
    st.team_id,
    st.team_name,
    st.short_code,
    st.captain_name,
    st.captain_role,
    st.captain_photo_path,
    st.logo_path,
    coalesce(t.is_active, true) AS is_active,
    coalesce(s.initial_purse_per_team, t.initial_purse, 100000.00)::NUMERIC(12, 2) AS initial_purse,
    s.id AS session_id,
    s.season_label
  FROM public.session_teams st
  JOIN public.auction_sessions s ON s.id = st.session_id
  LEFT JOIN public.teams t ON t.id = st.team_id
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
-- 3. Setup-Level Pool Price Defaults on `public.auction_setup_settings`
-- ----------------------------------------------------------------------------
ALTER TABLE public.auction_setup_settings
  ADD COLUMN IF NOT EXISTS pool_a_base_price NUMERIC(12, 2) NOT NULL DEFAULT 8000.00,
  ADD COLUMN IF NOT EXISTS pool_a_min_increment NUMERIC(12, 2) NOT NULL DEFAULT 500.00,
  ADD COLUMN IF NOT EXISTS pool_b_base_price NUMERIC(12, 2) NOT NULL DEFAULT 4000.00,
  ADD COLUMN IF NOT EXISTS pool_b_min_increment NUMERIC(12, 2) NOT NULL DEFAULT 500.00;

-- Backfill pool defaults from the most recently created session's pool configs
DO $$
DECLARE
  v_latest_session_id UUID;
  v_pa_base NUMERIC(12, 2);
  v_pa_inc NUMERIC(12, 2);
  v_pb_base NUMERIC(12, 2);
  v_pb_inc NUMERIC(12, 2);
BEGIN
  SELECT id INTO v_latest_session_id
  FROM public.auction_sessions
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_latest_session_id IS NOT NULL THEN
    SELECT base_price, min_bid_increment INTO v_pa_base, v_pa_inc
    FROM public.pool_configurations
    WHERE session_id = v_latest_session_id AND pool_name = 'Pool A';

    SELECT base_price, min_bid_increment INTO v_pb_base, v_pb_inc
    FROM public.pool_configurations
    WHERE session_id = v_latest_session_id AND pool_name = 'Pool B';

    UPDATE public.auction_setup_settings
    SET
      pool_a_base_price = coalesce(v_pa_base, pool_a_base_price),
      pool_a_min_increment = coalesce(v_pa_inc, pool_a_min_increment),
      pool_b_base_price = coalesce(v_pb_base, pool_b_base_price),
      pool_b_min_increment = coalesce(v_pb_inc, pool_b_min_increment)
    WHERE id = 'default';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Protect Snapshot Logos in `osl_update_team_logo`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_update_team_logo(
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

  -- Never delete an old logo file if still referenced by another team OR any session snapshot
  IF v_old_logo_path IS NOT NULL AND v_old_logo_path IS DISTINCT FROM p_logo_path THEN
    SELECT (
      NOT EXISTS (
        SELECT 1 FROM public.teams WHERE id <> p_team_id AND logo_path = v_old_logo_path
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.session_teams WHERE logo_path = v_old_logo_path
      )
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

REVOKE ALL ON FUNCTION public.osl_update_team_logo(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_update_team_logo(UUID, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Update `osl_remove_team` for Safe Removal from Upcoming Setup
--    Removing a team from upcoming configuration does NOT mutate or block on
--    active/completed sessions because those sessions own immutable snapshots
--    inside `public.session_teams`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_remove_team(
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
  v_has_session_history BOOLEAN;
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

  -- Enforce minimum viable participating team count for upcoming auctions
  SELECT count(*) INTO v_active_count
  FROM public.teams
  WHERE is_active = true;

  IF v_team.is_active AND v_active_count <= 2 THEN
    RAISE EXCEPTION 'Validation Error: At least 2 participating teams are required for an auction.';
  END IF;

  -- Check if referenced by any non-draft session (live, paused, completed) or historical records
  SELECT (
    EXISTS (
      SELECT 1
      FROM public.session_teams st
      JOIN public.auction_sessions s ON s.id = st.session_id
      WHERE st.team_id = p_team_id
        AND s.status NOT IN ('draft', 'setup')
    )
    OR EXISTS (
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
  ) INTO v_has_session_history;

  SELECT EXISTS (
    SELECT 1 FROM public.app_captain_users WHERE team_id = p_team_id
  ) INTO v_has_captain_account;

  -- Remove from any draft/setup upcoming session only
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

  IF v_has_session_history OR v_has_captain_account THEN
    -- Preserve active/historical session FK integrity while removing completely from upcoming setup
    UPDATE public.teams
    SET is_active = false,
        updated_at = clock_timestamp()
    WHERE id = p_team_id;

    v_action := 'removed_from_setup';
  ELSE
    -- Zero active/historical references: safe to delete completely
    IF v_team.logo_path IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.teams WHERE id <> p_team_id AND logo_path = v_team.logo_path
      ) AND NOT EXISTS (
        SELECT 1 FROM public.session_teams WHERE logo_path = v_team.logo_path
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
    CASE WHEN v_action = 'deleted' THEN 'team_deleted' ELSE 'team_removed_from_setup' END,
    auth.uid(),
    jsonb_build_object(
      'team_id', p_team_id,
      'team_name', v_team.name,
      'action', v_action,
      'had_history', v_has_session_history
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'team_id', p_team_id,
    'team_name', v_team.name,
    'action', v_action,
    'had_history', v_has_session_history,
    'deleted_logo_path', v_deletable_logo_path
  );
END;
$$;

REVOKE ALL ON FUNCTION public.osl_remove_team(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_remove_team(UUID, UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Update `osl_create_and_start_session` to Atomically Snapshot Setup State
--    into the New Session (including `session_teams` snapshot & pool defaults)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.osl_create_and_start_session(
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
  v_exact_pool_a BOOLEAN;
  v_pa_base NUMERIC(12, 2);
  v_pa_inc NUMERIC(12, 2);
  v_pb_base NUMERIC(12, 2);
  v_pb_inc NUMERIC(12, 2);
  v_cap_photo_path TEXT;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can create and start a new auction session.';
  END IF;

  -- Stage 2: Validate complete upcoming configuration before modifying anything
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
    min_pool_b_players,
    exact_pool_a_allocation,
    pool_a_base_price,
    pool_a_min_increment,
    pool_b_base_price,
    pool_b_min_increment
  INTO v_setup_rec
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_rec.initial_purse_per_team, 100000.00);
  v_min_squad_size := coalesce(v_setup_rec.min_squad_size, 1);
  v_min_pool_a := v_setup_rec.min_pool_a_players;
  v_min_pool_b := coalesce(v_setup_rec.min_pool_b_players, 0);
  v_exact_pool_a := coalesce(v_setup_rec.exact_pool_a_allocation, false);
  v_pa_base := coalesce(v_setup_rec.pool_a_base_price, 8000.00);
  v_pa_inc := coalesce(v_setup_rec.pool_a_min_increment, 500.00);
  v_pb_base := coalesce(v_setup_rec.pool_b_base_price, 4000.00);
  v_pb_inc := coalesce(v_setup_rec.pool_b_min_increment, 500.00);

  IF v_exact_pool_a AND v_min_pool_a IS NULL THEN
    RAISE EXCEPTION 'Validation Error: Exact Pool A Allocation requires a configured Pool A player count.';
  END IF;

  IF v_min_pool_a IS NOT NULL AND (v_min_pool_a + v_min_pool_b) > v_min_squad_size THEN
    RAISE EXCEPTION 'Validation Error: Sum of Pool A minimum (%) and Pool B minimum (%) cannot exceed Minimum Squad Size (%).',
      v_min_pool_a, v_min_pool_b, v_min_squad_size;
  END IF;

  -- Close out previous non-completed session(s), preserving their immutable snapshots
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

  -- Stage 3 & 4 (atomic inside this transaction): Create and initialize new session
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
    min_pool_b_players,
    exact_pool_a_allocation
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
    v_min_pool_b,
    v_exact_pool_a
  ) RETURNING id INTO v_new_session_id;

  -- Snapshot all participating upcoming teams into session_teams
  INSERT INTO public.session_teams (
    session_id,
    team_id,
    team_name,
    short_code,
    captain_name,
    captain_role,
    captain_photo_path,
    logo_path
  )
  SELECT
    v_new_session_id,
    t.id,
    t.name,
    t.short_code,
    t.captain_name,
    t.captain_role,
    t.captain_photo_path,
    t.logo_path
  FROM public.teams t
  WHERE t.is_active = true
  ON CONFLICT (session_id, team_id) DO NOTHING;

  -- Snapshot all staged players into session-scoped players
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

  -- Snapshot upcoming pool configurations from auction_setup_settings
  INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
  VALUES
    (v_new_session_id, 'Pool A', v_pa_base, v_pa_inc),
    (v_new_session_id, 'Pool B', v_pb_base, v_pb_inc),
    (v_new_session_id, 'Unsold Final', v_pb_base, v_pb_inc)
  ON CONFLICT (session_id, pool_name) DO UPDATE SET
    base_price = EXCLUDED.base_price,
    min_bid_increment = EXCLUDED.min_bid_increment,
    updated_at = clock_timestamp();

  -- Initialize captains (from upcoming team definitions) and carry forward retained players
  FOR v_team_rec IN (SELECT * FROM public.teams WHERE is_active = true) LOOP
    v_cap_photo_path := v_team_rec.captain_photo_path;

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
      'exact_pool_a_allocation', v_exact_pool_a,
      'pool_a_base_price', v_pa_base,
      'pool_a_min_increment', v_pa_inc,
      'pool_b_base_price', v_pb_base,
      'pool_b_min_increment', v_pb_inc,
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
    'exact_pool_a_allocation', v_exact_pool_a,
    'participating_team_count', v_active_team_count,
    'terminated_previous_count', v_terminated_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.osl_create_and_start_session(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.osl_create_and_start_session(TEXT, TEXT) TO authenticated;
