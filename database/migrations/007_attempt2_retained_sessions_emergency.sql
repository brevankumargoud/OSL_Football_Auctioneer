-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 007 (Attempt 2)
-- File: database/migrations/007_attempt2_retained_sessions_emergency.sql
-- Description:
--   1. Isolates per-session initial_purse in `team_purse_balances` view and
--      `check_purse_balance_before_mutation()` trigger using
--      `coalesce(auction_sessions.initial_purse_per_team, teams.initial_purse)`.
--   2. Adds `osl_add_retained_player` RPC for team-scoped retained player creation.
--   3. Adds `osl_create_and_start_session` atomic RPC to terminate any previous
--      active session, create a brand-new session with snapshotted global purse,
--      carry over pool configs, captains, and retained players, and preserve all
--      historical records.
--   4. Adds `osl_emergency_remove_staged_players` atomic RPC to safely delete
--      only eligible staged auction players while protecting captains, retained
--      players, and any player with auction/squad history.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Per-Session Purse Isolation in View & Solvency Trigger
-- ----------------------------------------------------------------------------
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
  END AS is_purse_valid
FROM session_teams st
LEFT JOIN financial_summary f ON st.team_id = f.team_id AND st.session_id = f.session_id
LEFT JOIN roster_summary r ON st.team_id = r.team_id AND st.session_id = r.session_id;

CREATE OR REPLACE FUNCTION check_purse_balance_before_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_team_initial NUMERIC(12, 2);
  v_session_initial NUMERIC(12, 2);
  v_initial NUMERIC(12, 2);
  v_spent NUMERIC(12, 2);
  v_credited NUMERIC(12, 2);
  v_projected_remaining NUMERIC(12, 2);
BEGIN
  SELECT initial_purse INTO v_team_initial
  FROM public.teams
  WHERE id = NEW.team_id
  FOR UPDATE;

  IF v_team_initial IS NULL THEN
    RAISE EXCEPTION 'Financial integrity error: Team % does not exist.', NEW.team_id;
  END IF;

  SELECT initial_purse_per_team INTO v_session_initial
  FROM public.auction_sessions
  WHERE id = NEW.session_id;

  v_initial := coalesce(v_session_initial, v_team_initial);

  SELECT
    coalesce(sum(CASE WHEN is_credit = false THEN amount ELSE 0 END), 0.00),
    coalesce(sum(CASE WHEN is_credit = true AND transaction_type <> 'opening_balance' THEN amount ELSE 0 END), 0.00)
  INTO v_spent, v_credited
  FROM public.purse_ledger
  WHERE team_id = NEW.team_id AND session_id = NEW.session_id;

  IF NEW.is_credit = false THEN
    v_projected_remaining := (v_initial + v_credited) - (v_spent + NEW.amount);
    IF v_projected_remaining < 0 THEN
      RAISE EXCEPTION 'Financial violation: Transaction of ₹% exceeds available purse (Available: ₹%)',
        NEW.amount, (v_initial + v_credited - v_spent);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Retained Player Management RPC: osl_add_retained_player
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_add_retained_player(
  p_session_id UUID,
  p_team_id UUID,
  p_name TEXT,
  p_role player_role,
  p_photo_path TEXT DEFAULT NULL,
  p_player_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_trimmed_name TEXT;
  v_team RECORD;
  v_session RECORD;
  v_player_id UUID;
  v_squad_member_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can add retained players.';
  END IF;

  v_trimmed_name := trim(both ' ' from p_name);
  IF v_trimmed_name IS NULL OR length(v_trimmed_name) = 0 THEN
    RAISE EXCEPTION 'Validation Error: Retained player name cannot be empty.';
  END IF;

  IF p_role IS NULL THEN
    RAISE EXCEPTION 'Validation Error: Retained player position/role is required.';
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  -- Check if a player with this name already exists
  SELECT id INTO v_player_id
  FROM public.players
  WHERE lower(trim(both ' ' from name)) = lower(v_trimmed_name)
  LIMIT 1;

  IF v_player_id IS NOT NULL THEN
    -- Prevent duplicate assignment in the same session or overwriting non-retained players
    IF EXISTS (
      SELECT 1 FROM public.team_squad_members
      WHERE session_id = p_session_id AND player_id = v_player_id
    ) THEN
      RAISE EXCEPTION 'Duplicate Assignment: Player "%" is already assigned to a squad in this session.', v_trimmed_name;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.players
      WHERE id = v_player_id AND (is_captain = true OR is_retained = false)
    ) THEN
      RAISE EXCEPTION 'Conflict: A non-retained player or captain named "%" already exists.', v_trimmed_name;
    END IF;

    UPDATE public.players
    SET role = p_role,
        role_detail = format('%s (Retained)', p_role),
        photo_path = coalesce(p_photo_path, photo_path),
        updated_at = clock_timestamp()
    WHERE id = v_player_id;
  ELSE
    INSERT INTO public.players (
      id,
      name,
      role,
      role_detail,
      pool,
      dept,
      photo_path,
      is_captain,
      is_retained
    ) VALUES (
      coalesce(p_player_id, gen_random_uuid()),
      v_trimmed_name,
      p_role,
      format('%s (Retained)', p_role),
      'Pool A',
      'Retained Slot',
      p_photo_path,
      false,
      true
    ) RETURNING id INTO v_player_id;
  END IF;

  INSERT INTO public.team_squad_members (
    session_id,
    team_id,
    player_id,
    acquisition_type,
    cost,
    assigned_at
  ) VALUES (
    p_session_id,
    p_team_id,
    v_player_id,
    'retained',
    0.00,
    clock_timestamp()
  ) RETURNING id INTO v_squad_member_id;

  INSERT INTO public.purse_ledger (
    session_id,
    team_id,
    transaction_type,
    amount,
    is_credit,
    player_id,
    description,
    created_at
  ) VALUES (
    p_session_id,
    p_team_id,
    'retention_allocation',
    0.00,
    false,
    v_player_id,
    format('Retained assignment: %s (₹0 against purse)', v_trimmed_name),
    clock_timestamp()
  );

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'retained_player_added',
    auth.uid(),
    jsonb_build_object(
      'squad_member_id', v_squad_member_id,
      'team_id', p_team_id,
      'player_id', v_player_id,
      'player_name', v_trimmed_name,
      'role', p_role
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'player_id', v_player_id,
    'squad_member_id', v_squad_member_id,
    'team_id', p_team_id,
    'name', v_trimmed_name,
    'role', p_role,
    'photo_path', p_photo_path
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_add_retained_player(UUID, UUID, TEXT, player_role, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_add_retained_player(UUID, UUID, TEXT, player_role, TEXT, UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. New Auction Session Creation & Previous-Session Termination RPC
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

  -- 1. Verify eligible auctionable players exist before terminating anything
  SELECT count(*) INTO v_pool_a_count
  FROM public.players
  WHERE pool = 'Pool A' AND is_captain = false AND is_retained = false;

  SELECT count(*) INTO v_pool_b_count
  FROM public.players
  WHERE pool = 'Pool B' AND is_captain = false AND is_retained = false;

  IF (v_pool_a_count + v_pool_b_count) = 0 THEN
    RAISE EXCEPTION 'Cannot start new session: No eligible players found in Pool A or Pool B.';
  END IF;

  -- 2. Snapshot global Initial Purse Per Team
  SELECT initial_purse_per_team INTO v_setup_purse
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_purse, 100000.00);

  -- 3. Capture most recent session (if any) for pool_configurations & retained carry-over
  SELECT * INTO v_prev_session
  FROM public.auction_sessions
  ORDER BY created_at DESC
  LIMIT 1;

  -- 4. Terminate all non-completed sessions and cancel any dangling active lots (preserving history)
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

  -- Re-fetch latest session for config carry-over
  SELECT * INTO v_prev_session
  FROM public.auction_sessions
  ORDER BY created_at DESC
  LIMIT 1;

  SELECT count(*) INTO v_session_count FROM public.auction_sessions;
  v_season_label := coalesce(nullif(trim(p_season_label), ''), v_prev_session.season_label, '2025-26 Season');
  v_title := coalesce(nullif(trim(p_title), ''), format('OSL Auction Session #%s', v_session_count + 1));

  -- 5. Create new live session with snapshotted initial_purse_per_team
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
-- 4. Emergency Staged-Player Removal RPC: osl_emergency_remove_staged_players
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

  -- Block if any lot is currently active on the auction block
  IF EXISTS (SELECT 1 FROM public.auction_lots WHERE outcome = 'active') THEN
    RAISE EXCEPTION 'Conflict: Cannot remove staged players while an active lot is on the auction block.';
  END IF;

  -- Collect photo_paths of eligible players for post-commit Storage cleanup
  SELECT coalesce(array_agg(p.photo_path) FILTER (WHERE p.photo_path IS NOT NULL), ARRAY[]::TEXT[])
  INTO v_photo_paths
  FROM public.players p
  WHERE p.is_captain = false
    AND p.is_retained = false
    AND NOT EXISTS (SELECT 1 FROM public.auction_lots al WHERE al.player_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM public.team_squad_members sm WHERE sm.player_id = p.id);

  -- Delete ONLY eligible staged players (no captain, no retained, no lots, no squad records)
  WITH deleted AS (
    DELETE FROM public.players p
    WHERE p.is_captain = false
      AND p.is_retained = false
      AND NOT EXISTS (SELECT 1 FROM public.auction_lots al WHERE al.player_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.team_squad_members sm WHERE sm.player_id = p.id)
    RETURNING p.id
  )
  SELECT count(*) INTO v_deleted_count FROM deleted;

  SELECT count(*) INTO v_preserved_count FROM public.players;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    NULL,
    'emergency_staged_players_removed',
    auth.uid(),
    jsonb_build_object(
      'deleted_count', v_deleted_count,
      'preserved_protected_count', v_preserved_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'deleted_count', v_deleted_count,
    'preserved_protected_count', v_preserved_count,
    'deleted_photo_paths', to_jsonb(v_photo_paths)
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_emergency_remove_staged_players() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_emergency_remove_staged_players() TO authenticated;
