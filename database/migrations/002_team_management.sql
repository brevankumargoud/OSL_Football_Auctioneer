-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 002
-- File: database/migrations/002_team_management.sql
-- Description:
--   1. Provides authoritative stored procedure `osl_update_team` for administrator-driven
--      updates to team details (name, captain name, captain role).
--   2. Enforces non-empty validation, duplicate name prevention (ignoring case/whitespace),
--      and preserves team UUIDs and existing foreign key relationships.
--   3. Logs immutable audit event for every team modification.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- Function: osl_update_team
-- ----------------------------------------------------------------------------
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
  -- 1. Authorization check
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can modify team details.';
  END IF;

  -- 2. Input validation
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

  -- 3. Lock team row
  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team with ID % not found.', p_team_id;
  END IF;

  v_old_name := v_team.name;

  -- 4. Check for duplicate team name (case-insensitive, excluding current team)
  IF EXISTS (
    SELECT 1 FROM public.teams
    WHERE id <> p_team_id
      AND lower(trim(both ' ' from name)) = lower(v_trimmed_name)
  ) THEN
    RAISE EXCEPTION 'Duplicate Team Name: Another franchise is already registered as "%".', v_trimmed_name;
  END IF;

  -- 5. Update team details (preserving id, initial_purse, and all ledger integrity)
  UPDATE public.teams
  SET name = v_trimmed_name,
      captain_name = v_trimmed_captain,
      captain_role = p_captain_role,
      updated_at = clock_timestamp()
  WHERE id = p_team_id;

  -- 6. Also sync captain record in players table if present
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

  -- 7. Record immutable audit event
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

-- Revoke all from public/anon, grant execute only to authenticated
REVOKE ALL ON FUNCTION osl_update_team(UUID, TEXT, TEXT, player_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_update_team(UUID, TEXT, TEXT, player_role) TO authenticated;
