-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 011 (pg-safeupdate WHERE Clauses)
-- File: database/migrations/011_safeupdate_where_clauses.sql
-- Description:
--   Supabase enforces `pg-safeupdate`, which rejects `UPDATE` and `DELETE`
--   statements without a `WHERE` clause. This migration updates
--   `osl_reset_entire_auction_data()` and `osl_emergency_remove_staged_players()`
--   to include explicit `WHERE` clauses on every full-table `UPDATE`/`DELETE`.
-- ============================================================================

SET search_path = public, auth, pg_temp;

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
    WHERE id IS NOT NULL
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
  --    Every statement includes a WHERE clause for pg-safeupdate compatibility
  UPDATE public.auction_sessions
  SET active_lot_id = NULL
  WHERE active_lot_id IS NOT NULL;

  DELETE FROM public.bids WHERE id IS NOT NULL;
  DELETE FROM public.purse_ledger WHERE id IS NOT NULL;
  DELETE FROM public.team_squad_members WHERE id IS NOT NULL;
  DELETE FROM public.auction_lots WHERE id IS NOT NULL;
  DELETE FROM public.pool_configurations WHERE id IS NOT NULL;
  DELETE FROM public.players WHERE id IS NOT NULL;
  DELETE FROM public.staging_players WHERE id IS NOT NULL;
  DELETE FROM public.auction_sessions WHERE id IS NOT NULL;
  DELETE FROM public.audit_events WHERE id IS NOT NULL;

  -- 4. Reset structural 5-team slots to clean, unconfigured defaults
  UPDATE public.teams
  SET name = '__reset_' || id::TEXT,
      short_code = '__R_' || substr(id::TEXT, 1, 8)
  WHERE id IS NOT NULL;

  SELECT coalesce(array_agg(id ORDER BY created_at ASC, id ASC), ARRAY[]::UUID[])
  INTO v_team_ids
  FROM public.teams;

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
