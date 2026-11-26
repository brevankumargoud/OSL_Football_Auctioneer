-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 006
-- File: database/migrations/006_global_initial_purse.sql
-- Description:
--   1. Creates `public.auction_setup_settings` to store the centralized
--      `initial_purse_per_team` configuration independently from any running
--      live auction session.
--   2. Adds `initial_purse_per_team` snapshot column to `auction_sessions`.
--   3. Updates `osl_start_session` to apply `auction_setup_settings.initial_purse_per_team`
--      uniformly when a draft/setup session starts.
--   4. Restores 4-parameter `osl_update_team` (name, captain, role).
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- 1. Centralized pre-auction setup settings (independent of live session)
CREATE TABLE IF NOT EXISTS public.auction_setup_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  initial_purse_per_team NUMERIC(12, 2) NOT NULL DEFAULT 100000.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT chk_setup_initial_purse_positive CHECK (initial_purse_per_team > 0)
);

ALTER TABLE public.auction_setup_settings ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON TABLE public.auction_setup_settings TO anon, authenticated;
GRANT INSERT, UPDATE ON TABLE public.auction_setup_settings TO authenticated;

DROP POLICY IF EXISTS "Allow public read setup settings" ON public.auction_setup_settings;
CREATE POLICY "Allow public read setup settings"
ON public.auction_setup_settings FOR SELECT
USING (true);

DROP POLICY IF EXISTS "Allow admin write setup settings" ON public.auction_setup_settings;
CREATE POLICY "Allow admin write setup settings"
ON public.auction_setup_settings FOR ALL
TO authenticated
USING (is_auction_admin())
WITH CHECK (is_auction_admin());

INSERT INTO public.auction_setup_settings (id, initial_purse_per_team)
VALUES ('default', 100000.00)
ON CONFLICT (id) DO NOTHING;

-- 2. Add snapshot column to auction_sessions
ALTER TABLE public.auction_sessions
ADD COLUMN IF NOT EXISTS initial_purse_per_team NUMERIC(12, 2) NOT NULL DEFAULT 100000.00;

DO $$ BEGIN
  ALTER TABLE public.auction_sessions
  ADD CONSTRAINT chk_session_initial_purse_positive CHECK (initial_purse_per_team > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Restore 4-parameter osl_update_team
DROP FUNCTION IF EXISTS osl_update_team(UUID, TEXT, TEXT, player_role, NUMERIC);

CREATE OR REPLACE FUNCTION osl_update_team(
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

  v_trimmed_name := trim(both ' ' from p_name);
  v_trimmed_captain := trim(both ' ' from p_captain_name);

  IF v_trimmed_name IS NULL OR length(v_trimmed_name) = 0 THEN
    RAISE EXCEPTION 'Validation Error: Team name cannot be empty.';
  END IF;

  IF v_trimmed_captain IS NULL OR length(v_trimmed_captain) = 0 THEN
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

  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE id <> p_team_id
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

  UPDATE public.players
  SET name = v_trimmed_captain,
      role = p_captain_role,
      updated_at = clock_timestamp()
  WHERE is_captain = true
    AND (
      id IN (
        SELECT player_id FROM public.team_squad_members
        WHERE team_id = p_team_id AND acquisition_type = 'captain'
      )
      OR name = v_team.captain_name
    );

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

REVOKE ALL ON FUNCTION osl_update_team(UUID, TEXT, TEXT, player_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_update_team(UUID, TEXT, TEXT, player_role) TO authenticated;

-- 4. Update osl_start_session to apply setup's initial_purse_per_team
CREATE OR REPLACE FUNCTION osl_start_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_pool_a_count INT;
  v_pool_b_count INT;
  v_config_count INT;
  v_setup_purse NUMERIC(12, 2);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can start an auction session.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction session % not found.', p_session_id;
  END IF;

  IF v_session.status NOT IN ('draft', 'setup') THEN
    RAISE EXCEPTION 'Cannot start session: Current status is "%". Must be "draft" or "setup".', v_session.status;
  END IF;

  SELECT count(*) INTO v_config_count
  FROM public.pool_configurations
  WHERE session_id = p_session_id;

  IF v_config_count < 2 THEN
    RAISE EXCEPTION 'Configuration incomplete: Session must have at least Pool A and Pool B configurations defined.';
  END IF;

  INSERT INTO public.pool_configurations (session_id, pool_name, base_price, min_bid_increment)
  SELECT p_session_id, 'Unsold Final', 4000.00, 500.00
  WHERE NOT EXISTS (
    SELECT 1 FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = 'Unsold Final'
  );

  SELECT count(*) INTO v_pool_a_count
  FROM public.players
  WHERE pool = 'Pool A' AND is_captain = false AND is_retained = false;

  SELECT count(*) INTO v_pool_b_count
  FROM public.players
  WHERE pool = 'Pool B' AND is_captain = false AND is_retained = false;

  IF (v_pool_a_count + v_pool_b_count) = 0 THEN
    RAISE EXCEPTION 'Cannot start session: No eligible players found in Pool A or Pool B.';
  END IF;

  SELECT initial_purse_per_team INTO v_setup_purse
  FROM public.auction_setup_settings
  WHERE id = 'default';

  v_setup_purse := coalesce(v_setup_purse, v_session.initial_purse_per_team, 100000.00);

  IF NOT EXISTS (
    SELECT 1 FROM public.purse_ledger
    WHERE session_id = p_session_id AND transaction_type = 'player_purchase'
  ) THEN
    UPDATE public.teams
    SET initial_purse = v_setup_purse,
        updated_at = clock_timestamp();
  END IF;

  UPDATE public.auction_sessions
  SET status = 'live',
      is_live_started = true,
      active_stage = 'pool_a',
      initial_purse_per_team = v_setup_purse,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'session_started',
    auth.uid(),
    jsonb_build_object(
      'session_id', p_session_id,
      'season_label', v_session.season_label,
      'initial_purse_per_team', v_setup_purse,
      'eligible_pool_a', v_pool_a_count,
      'eligible_pool_b', v_pool_b_count
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'session_id', p_session_id,
    'session_status', 'live',
    'active_stage', 'pool_a',
    'initial_purse_per_team', v_setup_purse
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_start_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_start_session(UUID) TO authenticated;
