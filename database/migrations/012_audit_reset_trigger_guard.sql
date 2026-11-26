-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 012 (Audit Immutability Reset Guard)
-- File: database/migrations/012_audit_reset_trigger_guard.sql
-- Description:
--   `trg_audit_events_immutable` blocks all UPDATE/DELETE on `audit_events`,
--   which prevented `osl_reset_entire_auction_data()` from wiping prior auction
--   audit logs during a Fresh Auction Day Reset.
--   This migration:
--     1. Updates `enforce_immutable_audit()` to permit deletion ONLY when BOTH
--        `is_auction_admin()` is true AND the transaction-local setting
--        `osl.allow_full_reset = 'true'` is active (never for normal queries).
--     2. Updates `osl_reset_entire_auction_data()` to enable that transaction-
--        local setting solely for the `DELETE FROM public.audit_events` step
--        and immediately clear it afterward.
-- ============================================================================

SET search_path = public, auth, pg_temp;

CREATE OR REPLACE FUNCTION enforce_immutable_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('osl.allow_full_reset', true) = 'true'
     AND is_auction_admin()
  THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'Integrity violation: Audit event records are strictly immutable and cannot be updated or deleted.';
END;
$$;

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

  -- Transaction-local bypass solely for clearing prior auction audit logs during full reset.
  -- Must run BEFORE deleting auction_sessions because audit_events.session_id has ON DELETE SET NULL,
  -- which would otherwise fire an UPDATE on audit_events and hit trg_audit_events_immutable.
  PERFORM set_config('osl.allow_full_reset', 'true', true);
  DELETE FROM public.audit_events WHERE id IS NOT NULL;
  PERFORM set_config('osl.allow_full_reset', 'false', true);

  DELETE FROM public.auction_sessions WHERE id IS NOT NULL;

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
