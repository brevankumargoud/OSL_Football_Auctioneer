-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 015 (Duplicate Guard & Friendly Errors)
-- File: database/migrations/015_friendly_duplicate_guards.sql
-- Description:
--   Validates before cloning into `public.players` inside
--   `osl_create_and_start_session` so duplicate player/captain/retained names
--   produce clear application-level conflict messages rather than raw
--   unique-constraint errors, and deduplicates team captain provisioning cleanly.
-- ============================================================================

SET search_path = public, auth, pg_temp;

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

  -- Check for duplicate names between staged players and team captains before modifying sessions
  SELECT sp.name INTO v_conflict_name
  FROM public.staging_players sp
  JOIN public.teams t
    ON lower(trim(both ' ' from sp.name)) = lower(trim(both ' ' from t.captain_name))
  LIMIT 1;

  IF v_conflict_name IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate Name Conflict: Player "%" is also assigned as a team captain. Please use unique names.', v_conflict_name;
  END IF;

  -- Check for duplicate captain names across teams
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

  -- Carry forward retained players from the most recent previous session (skipping any conflict cleanly)
  IF v_prev_session.id IS NOT NULL THEN
    FOR v_ret_rec IN (
      SELECT sm.team_id, p.name, p.role, p.role_detail, p.pool, p.dept, p.photo_url, p.photo_path, p.notes
      FROM public.team_squad_members sm
      JOIN public.players p ON p.id = sm.player_id
      WHERE sm.session_id = v_prev_session.id
        AND sm.acquisition_type = 'retained'
    ) LOOP
      IF EXISTS (
        SELECT 1 FROM public.players
        WHERE session_id = v_new_session_id
          AND lower(trim(both ' ' from name)) = lower(trim(both ' ' from v_ret_rec.name))
      ) THEN
        RAISE EXCEPTION 'Duplicate Name Conflict: Retained player "%" conflicts with another player or captain. Please use unique names.', v_ret_rec.name;
      END IF;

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
