-- ============================================================================
-- OSL AUCTION ENGINE // Database Relational Schema & Security Specification
-- Target Platform: Supabase PostgreSQL 15+
-- File: database/osl_schema.sql
-- Revision: Focused Correction Pass (Lifecycle, Concurrency & Security Hardening)
--
-- Notice:
--   This file is a standalone SQL script designed for deliberate, manual
--   review and execution in the Supabase SQL Editor.
--   - Does NOT modify Supabase-managed schemas (auth, storage, realtime, vault).
--   - Does NOT invent fictional player rosters or hardcode unconfirmed prices.
--   - Eliminates SECURITY DEFINER privilege escalation vulnerabilities.
--   - Enforces atomic transaction boundaries for all state-changing operations.
--   - Revokes direct write privileges from authenticated users on transactional tables.
-- ============================================================================

-- Ensure working in the public schema
SET search_path = public;

-- Enable cryptographic extension for UUID generation (standard in Supabase)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- SECTION 1: CUSTOM ENUM TYPES & DOMAINS
-- ============================================================================

DO $$ BEGIN
  CREATE TYPE player_role AS ENUM (
    'Forward',
    'Midfielder',
    'Defender',
    'Goalkeeper'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE player_pool AS ENUM (
    'Pool A',
    'Pool B'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE session_status AS ENUM (
    'draft',
    'setup',
    'live',
    'paused',
    'completed'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE session_stage AS ENUM (
    'pool_a',
    'pool_b',
    'unsold_final',
    'concluded'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE lot_outcome AS ENUM (
    'pending',
    'active',
    'sold',
    'unsold',
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE squad_acquisition_type AS ENUM (
    'captain',
    'retained',
    'auction'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE purse_transaction_type AS ENUM (
    'opening_balance',
    'player_purchase',
    'retention_allocation',
    'admin_adjustment',
    'penalty',
    'refund'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================================
-- SECTION 2: ACCESS CONTROL & SECURITY FUNCTIONS
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Table: app_admin_users
-- Description:
--   Explicit administrator registry for Supabase Auth users.
-- Security:
--   - A generic authenticated JWT role is NEVER granted admin rights.
--   - Admin privileges require an explicit record in this table or Supabase service_role.
--   - Direct writes (INSERT, UPDATE, DELETE, TRUNCATE) are revoked from all client roles.
--   - RLS strictly prevents ordinary users from modifying this table.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_admin_users (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'auction_admin' CHECK (role IN ('auction_admin', 'super_admin')),
  notes TEXT,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE app_admin_users ENABLE ROW LEVEL SECURITY;

-- Revoke all direct modification permissions
REVOKE ALL ON TABLE app_admin_users FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Function: is_auction_admin()
-- Security & Definer Rules:
--   - In a SECURITY DEFINER function, 'current_user' evaluates to the DEFINER
--     (postgres), NOT the caller. Checking current_user = 'postgres' inside
--     SECURITY DEFINER would grant EVERY caller admin access.
--   - We instead evaluate:
--     1. session_user (the original database session user) for direct SQL Editor connections.
--     2. request.jwt.claim.role = 'service_role' for trusted backend callers.
--     3. auth.uid() against public.app_admin_users for authenticated browser administrators.
--     4. auth.jwt() -> 'app_metadata' ->> 'role' (which is server-controlled and
--        CANNOT be edited by end users, unlike user_metadata).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION is_auction_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session_user TEXT;
  v_jwt_role TEXT;
  v_uid UUID;
BEGIN
  -- 1. Direct superuser / SQL Editor session (outside PostgREST JWT context)
  v_session_user := session_user;
  v_jwt_role := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), '');

  IF v_session_user IN ('postgres', 'supabase_admin') AND v_jwt_role = '' THEN
    RETURN true;
  END IF;

  -- 2. Trusted backend service_role key
  IF v_jwt_role = 'service_role' THEN
    RETURN true;
  END IF;

  -- 3. Check authenticated Supabase user ID
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  -- Check explicit admin registry table
  IF EXISTS (
    SELECT 1 FROM public.app_admin_users
    WHERE user_id = v_uid AND role IN ('auction_admin', 'super_admin')
  ) THEN
    RETURN true;
  END IF;

  -- 4. Check server-controlled app_metadata (never user-editable user_metadata)
  IF coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') IN ('auction_admin', 'super_admin') THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

-- Revoke public execution on authorization function
REVOKE ALL ON FUNCTION is_auction_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION is_auction_admin() TO authenticated;

-- Shared timestamp trigger
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$;

-- Immutability enforcement trigger for audit logs
CREATE OR REPLACE FUNCTION enforce_immutable_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Integrity violation: Audit event records are strictly immutable and cannot be updated or deleted.';
END;
$$;

-- ============================================================================
-- SECTION 3: CORE APPLICATION TABLES
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Table: teams
-- Description: The five confirmed OSL franchises and initial purse allocations.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  short_code TEXT NOT NULL,
  captain_name TEXT NOT NULL,
  captain_role player_role NOT NULL,
  initial_purse NUMERIC(12, 2) NOT NULL DEFAULT 100000.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT uq_teams_name UNIQUE (name),
  CONSTRAINT uq_teams_short_code UNIQUE (short_code),
  CONSTRAINT chk_teams_initial_purse CHECK (initial_purse >= 0)
);

DROP TRIGGER IF EXISTS trg_teams_updated_at ON teams;
CREATE TRIGGER trg_teams_updated_at
BEFORE UPDATE ON teams
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- Table: auction_sessions
-- Description: Tournament auction session state, stage progression, and active lot.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auction_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  season_label TEXT NOT NULL, -- E.g. '2025-26 Season'
  title TEXT NOT NULL,
  status session_status NOT NULL DEFAULT 'draft',
  active_stage session_stage NOT NULL DEFAULT 'pool_a',
  active_lot_id UUID, -- References auction_lots(id) with single-session validation trigger
  is_live_started BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

DROP TRIGGER IF EXISTS trg_auction_sessions_updated_at ON auction_sessions;
CREATE TRIGGER trg_auction_sessions_updated_at
BEFORE UPDATE ON auction_sessions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- Table: pool_configurations
-- Description: Configurable base prices and increments per session and pool.
--              Explicitly supports 'Pool A', 'Pool B', and 'Unsold Final'.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pool_configurations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
  pool_name TEXT NOT NULL CHECK (pool_name IN ('Pool A', 'Pool B', 'Unsold Final')),
  base_price NUMERIC(12, 2) NOT NULL,
  min_bid_increment NUMERIC(12, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT uq_session_pool UNIQUE (session_id, pool_name),
  CONSTRAINT chk_pool_base_price CHECK (base_price >= 0),
  CONSTRAINT chk_pool_min_increment CHECK (min_bid_increment > 0)
);

DROP TRIGGER IF EXISTS trg_pool_configurations_updated_at ON pool_configurations;
CREATE TRIGGER trg_pool_configurations_updated_at
BEFORE UPDATE ON pool_configurations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- Table: players
-- Description: Athlete directory across the organization.
-- Notice:
--   'is_captain' and 'is_retained' are strictly independent boolean flags.
--   Captains and Retained players are excluded from regular auction draws.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  role player_role NOT NULL,
  role_detail TEXT, -- Specific tactical position, e.g. 'CAM', 'Striker', 'CB'
  pool player_pool NOT NULL DEFAULT 'Pool A',
  dept TEXT, -- Academic/institutional branch or badge
  photo_url TEXT,
  is_captain BOOLEAN NOT NULL DEFAULT false,
  is_retained BOOLEAN NOT NULL DEFAULT false,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_players_role ON players (role);
CREATE INDEX IF NOT EXISTS idx_players_pool ON players (pool);
CREATE INDEX IF NOT EXISTS idx_players_flags ON players (is_captain, is_retained);

DROP TRIGGER IF EXISTS trg_players_updated_at ON players;
CREATE TRIGGER trg_players_updated_at
BEFORE UPDATE ON players
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- Table: auction_lots
-- Description:
--   Records every player brought onto the auction block for bidding.
-- Concurrency & Integrity Constraints:
--   - Partial index ensures AT MOST ONE active lot per session.
--   - Partial index ensures AT MOST ONE active draw per player.
--   - Partial index ensures a player can be SOLD AT MOST ONCE per session.
--   - Tracks FIFO unsold_order sequence atomically.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auction_lots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
  player_id UUID NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  lot_number INT NOT NULL, -- Sequential draw number within the session
  pool_at_draw TEXT NOT NULL CHECK (pool_at_draw IN ('Pool A', 'Pool B', 'Unsold Final')),
  outcome lot_outcome NOT NULL DEFAULT 'pending',
  base_price NUMERIC(12, 2) NOT NULL,
  current_bid NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  leading_team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
  final_price NUMERIC(12, 2),
  winning_team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
  unsold_order INT, -- Sequential index when marked unsold; NULL if sold
  drawn_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT uq_session_lot_number UNIQUE (session_id, lot_number),
  CONSTRAINT chk_lot_number_positive CHECK (lot_number >= 1),
  CONSTRAINT chk_lot_base_price CHECK (base_price >= 0),
  CONSTRAINT chk_lot_current_bid CHECK (current_bid >= 0),
  CONSTRAINT chk_lot_final_price CHECK (final_price IS NULL OR final_price >= base_price),

  -- Settlement integrity constraints
  CONSTRAINT chk_sold_lot_settlement CHECK (
    (outcome = 'sold' AND winning_team_id IS NOT NULL AND final_price IS NOT NULL AND settled_at IS NOT NULL)
    OR (outcome <> 'sold')
  ),
  CONSTRAINT chk_unsold_lot_settlement CHECK (
    (outcome = 'unsold' AND winning_team_id IS NULL AND final_price IS NULL AND unsold_order IS NOT NULL)
    OR (outcome <> 'unsold')
  )
);

-- Foreign key on auction_sessions to auction_lots
DO $$ BEGIN
  ALTER TABLE auction_sessions
  DROP CONSTRAINT IF EXISTS fk_session_active_lot;

  ALTER TABLE auction_sessions
  ADD CONSTRAINT fk_session_active_lot
  FOREIGN KEY (active_lot_id) REFERENCES auction_lots(id) ON DELETE SET NULL;
EXCEPTION WHEN undefined_table THEN NULL;
END $$;

-- Validation Trigger: Ensure active_lot_id belongs to the same session
CREATE OR REPLACE FUNCTION validate_session_active_lot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_lot_session_id UUID;
BEGIN
  IF NEW.active_lot_id IS NOT NULL THEN
    SELECT session_id INTO v_lot_session_id
    FROM public.auction_lots
    WHERE id = NEW.active_lot_id;

    IF v_lot_session_id IS NULL OR v_lot_session_id <> NEW.id THEN
      RAISE EXCEPTION 'Cross-session reference error: active_lot_id % does not belong to session %',
        NEW.active_lot_id, NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_session_active_lot ON auction_sessions;
CREATE TRIGGER trg_validate_session_active_lot
BEFORE INSERT OR UPDATE OF active_lot_id ON auction_sessions
FOR EACH ROW EXECUTE FUNCTION validate_session_active_lot();

-- Concurrency constraint: Exactly ONE active lot per session
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_lot_per_session
ON auction_lots (session_id)
WHERE (outcome = 'active');

-- Concurrency constraint: A player cannot be actively on the block more than once
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_player_draw
ON auction_lots (player_id)
WHERE (outcome = 'active');

-- Integrity constraint: A player can be marked SOLD at most once per session
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_sold_player_per_session
ON auction_lots (session_id, player_id)
WHERE (outcome = 'sold');

-- FIFO unsold retrieval index
CREATE INDEX IF NOT EXISTS idx_auction_lots_unsold_fifo
ON auction_lots (session_id, unsold_order ASC)
WHERE (outcome = 'unsold');

CREATE INDEX IF NOT EXISTS idx_auction_lots_player ON auction_lots (player_id);
CREATE INDEX IF NOT EXISTS idx_auction_lots_winning_team ON auction_lots (winning_team_id);

DROP TRIGGER IF EXISTS trg_auction_lots_updated_at ON auction_lots;
CREATE TRIGGER trg_auction_lots_updated_at
BEFORE UPDATE ON auction_lots
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- Table: team_squad_members
-- Description:
--   AUTHORITATIVE SOURCE OF TRUTH for squad rosters in an auction session.
--   Guarantees that a player is assigned to AT MOST ONE team in a session,
--   completely eliminating duplicate counting between captains, retained,
--   and auctioned athletes.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS team_squad_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
  team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  player_id UUID NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  acquisition_type squad_acquisition_type NOT NULL,
  lot_id UUID REFERENCES auction_lots(id) ON DELETE RESTRICT,
  cost NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- Rule: A player can belong to only ONE squad per session
  CONSTRAINT uq_session_player UNIQUE (session_id, player_id),
  -- Rule: Captains cost ₹0 against team purse
  CONSTRAINT chk_captain_zero_cost CHECK (
    acquisition_type <> 'captain' OR cost = 0.00
  ),
  -- Rule: Retained players cost ₹0 against team purse
  CONSTRAINT chk_retained_zero_cost CHECK (
    acquisition_type <> 'retained' OR cost = 0.00
  ),
  -- Rule: Auction acquisitions must link to a valid lot
  CONSTRAINT chk_auction_lot_link CHECK (
    (acquisition_type = 'auction' AND lot_id IS NOT NULL)
    OR (acquisition_type <> 'auction')
  )
);

CREATE INDEX IF NOT EXISTS idx_squad_members_team ON team_squad_members (team_id);
CREATE INDEX IF NOT EXISTS idx_squad_members_session ON team_squad_members (session_id);

-- ----------------------------------------------------------------------------
-- Table: bids
-- Description:
--   Chronological bid ledger. Every accepted bid event is preserved.
--   Removed unnecessary amount uniqueness constraint to guarantee all valid bids log.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bids (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id UUID NOT NULL REFERENCES auction_lots(id) ON DELETE RESTRICT,
  team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  bid_sequence INT NOT NULL, -- Sequential order: 1, 2, 3...
  bid_amount NUMERIC(12, 2) NOT NULL,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT uq_lot_bid_sequence UNIQUE (lot_id, bid_sequence),
  CONSTRAINT chk_bid_sequence_positive CHECK (bid_sequence >= 1),
  CONSTRAINT chk_bid_amount_positive CHECK (bid_amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_bids_lot_chronological ON bids (lot_id, bid_sequence ASC);
CREATE INDEX IF NOT EXISTS idx_bids_team ON bids (team_id);
CREATE INDEX IF NOT EXISTS idx_bids_placed_at ON bids (placed_at);

-- ----------------------------------------------------------------------------
-- Table: purse_ledger
-- Description:
--   Auditable, immutable ledger of all purse movements.
-- Transaction Direction Semantics:
--   - is_credit = false (Debit): Deducts from available purse (player_purchase, penalty, admin_adjustment debit).
--   - is_credit = true  (Credit): Adds to available purse (refund, admin_adjustment credit).
--   - opening_balance: Audit baseline entry. Does NOT add to teams.initial_purse to prevent double-counting.
--   - retention_allocation: Non-financial audit entry with amount = 0.00 and is_credit = false.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS purse_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
  team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  transaction_type purse_transaction_type NOT NULL,
  amount NUMERIC(12, 2) NOT NULL,
  is_credit BOOLEAN NOT NULL DEFAULT false,
  lot_id UUID REFERENCES auction_lots(id) ON DELETE RESTRICT,
  player_id UUID REFERENCES players(id) ON DELETE RESTRICT,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT chk_purse_amount_non_negative CHECK (amount >= 0),
  CONSTRAINT chk_retention_zero_amount CHECK (
    transaction_type <> 'retention_allocation' OR (amount = 0.00 AND is_credit = false)
  )
);

-- Integrity Constraint: A confirmed sale lot can be debited EXACTLY ONCE
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_lot_purchase_debit
ON purse_ledger (lot_id)
WHERE (transaction_type = 'player_purchase');

CREATE INDEX IF NOT EXISTS idx_purse_ledger_team ON purse_ledger (team_id);
CREATE INDEX IF NOT EXISTS idx_purse_ledger_session ON purse_ledger (session_id);
CREATE INDEX IF NOT EXISTS idx_purse_ledger_created_at ON purse_ledger (created_at ASC);

-- ----------------------------------------------------------------------------
-- Trigger: trg_validate_purse_balance
-- Description:
--   Enforces purse solvency under concurrent requests by acquiring a row lock
--   on the team and rejecting any debit that would result in a negative balance.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION check_purse_balance_before_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_initial NUMERIC(12, 2);
  v_spent NUMERIC(12, 2);
  v_credited NUMERIC(12, 2);
  v_projected_remaining NUMERIC(12, 2);
BEGIN
  -- Row-lock team record to serialize balance checks
  SELECT initial_purse INTO v_initial
  FROM public.teams
  WHERE id = NEW.team_id
  FOR UPDATE;

  IF v_initial IS NULL THEN
    RAISE EXCEPTION 'Financial integrity error: Team % does not exist.', NEW.team_id;
  END IF;

  -- Calculate current debits and credits excluding opening_balance double-counting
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

DROP TRIGGER IF EXISTS trg_validate_purse_balance ON purse_ledger;
CREATE TRIGGER trg_validate_purse_balance
BEFORE INSERT ON purse_ledger
FOR EACH ROW EXECUTE FUNCTION check_purse_balance_before_mutation();

-- ----------------------------------------------------------------------------
-- Table: audit_events
-- Description:
--   Immutable append-only audit trail for administrative auction actions.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID REFERENCES auction_sessions(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  actor_id UUID, -- References auth.users(id) when performed by an administrator
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_audit_events_session ON audit_events (session_id);
CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON audit_events (created_at DESC);

DROP TRIGGER IF EXISTS trg_audit_events_immutable ON audit_events;
CREATE TRIGGER trg_audit_events_immutable
BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION enforce_immutable_audit();

-- ============================================================================
-- SECTION 4: REAL-TIME UNIFIED LEDGER VIEW
-- ============================================================================

-- ----------------------------------------------------------------------------
-- View: team_purse_balances
-- Description:
--   Provides mathematically unified, real-time calculations of team purses
--   and squad counts for every team in every session.
-- Semantics:
--   - Uses team_squad_members as authoritative source (zero double-counting).
--   - Initial purse is the baseline. opening_balance rows are excluded from
--     credits to avoid counting initial purse twice.
--   - security_invoker = true enforces caller RLS.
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
    t.initial_purse,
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

-- ============================================================================
-- SECTION 5: ROW LEVEL SECURITY (RLS) & PRIVILEGE BOUNDARIES
-- ============================================================================

-- Enable RLS across all application tables
ALTER TABLE app_admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE auction_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pool_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE players ENABLE ROW LEVEL SECURITY;
ALTER TABLE auction_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_squad_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE bids ENABLE ROW LEVEL SECURITY;
ALTER TABLE purse_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- Principle of Least Privilege: Database Table Grants
-- ----------------------------------------------------------------------------

-- 1. Explicitly revoke direct writes from authenticated, anon, and PUBLIC on transactional & secure tables
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  public.auction_lots,
  public.bids,
  public.team_squad_members,
  public.purse_ledger,
  public.audit_events,
  public.app_admin_users
FROM PUBLIC, anon, authenticated;

-- 2. Explicitly revoke direct writes from anon and PUBLIC on catalog & configuration tables
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  public.teams,
  public.auction_sessions,
  public.pool_configurations,
  public.players
FROM PUBLIC, anon;

-- 3. Grant direct writes on catalog & configuration tables to authenticated (strictly gated by admin RLS)
GRANT INSERT, UPDATE, DELETE ON TABLE
  public.teams,
  public.auction_sessions,
  public.pool_configurations,
  public.players
TO authenticated;

-- 4. Public read grants for spectator / dashboard UI
GRANT SELECT ON TABLE
  public.teams,
  public.auction_sessions,
  public.pool_configurations,
  public.players,
  public.auction_lots,
  public.team_squad_members,
  public.bids,
  public.purse_ledger,
  public.team_purse_balances
TO anon, authenticated;

-- 5. Audit events & Admin users read access restricted to authenticated (further gated by admin RLS)
GRANT SELECT ON TABLE public.audit_events, public.app_admin_users TO authenticated;

-- ----------------------------------------------------------------------------
-- RLS Policies: Public Read Access
-- ----------------------------------------------------------------------------

DROP POLICY IF EXISTS "Allow public read teams" ON teams;
CREATE POLICY "Allow public read teams" ON teams FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read sessions" ON auction_sessions;
CREATE POLICY "Allow public read sessions" ON auction_sessions FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read pool_configurations" ON pool_configurations;
CREATE POLICY "Allow public read pool_configurations" ON pool_configurations FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read players" ON players;
CREATE POLICY "Allow public read players" ON players FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read auction_lots" ON auction_lots;
CREATE POLICY "Allow public read auction_lots" ON auction_lots FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read team_squad_members" ON team_squad_members;
CREATE POLICY "Allow public read team_squad_members" ON team_squad_members FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read bids" ON bids;
CREATE POLICY "Allow public read bids" ON bids FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow public read purse_ledger" ON purse_ledger;
CREATE POLICY "Allow public read purse_ledger" ON purse_ledger FOR SELECT USING (true);

-- ----------------------------------------------------------------------------
-- RLS Policies: Admin-Only Read Access
-- ----------------------------------------------------------------------------

DROP POLICY IF EXISTS "Allow admin read audit_events" ON audit_events;
CREATE POLICY "Allow admin read audit_events"
ON audit_events FOR SELECT
TO authenticated
USING (is_auction_admin());

DROP POLICY IF EXISTS "Allow admin read app_admin_users" ON app_admin_users;
CREATE POLICY "Allow admin read app_admin_users"
ON app_admin_users FOR SELECT
TO authenticated
USING (is_auction_admin() OR user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- RLS Policies: Strict Administrative Write Control
-- Transactional tables (auction_lots, bids, team_squad_members, purse_ledger)
-- CANNOT be directly modified from browser REST clients; mutations must execute
-- through trusted SECURITY DEFINER stored procedures.
-- Configuration and catalog tables permit direct admin management.
-- ----------------------------------------------------------------------------

DROP POLICY IF EXISTS "Allow admin write teams" ON teams;
CREATE POLICY "Allow admin write teams"
ON teams FOR ALL TO authenticated
USING (is_auction_admin())
WITH CHECK (is_auction_admin());

DROP POLICY IF EXISTS "Allow admin write auction_sessions" ON auction_sessions;
CREATE POLICY "Allow admin write auction_sessions"
ON auction_sessions FOR ALL TO authenticated
USING (is_auction_admin())
WITH CHECK (is_auction_admin());

DROP POLICY IF EXISTS "Allow admin write pool_configurations" ON pool_configurations;
CREATE POLICY "Allow admin write pool_configurations"
ON pool_configurations FOR ALL TO authenticated
USING (is_auction_admin())
WITH CHECK (is_auction_admin());

DROP POLICY IF EXISTS "Allow admin write players" ON players;
CREATE POLICY "Allow admin write players"
ON players FOR ALL TO authenticated
USING (is_auction_admin())
WITH CHECK (is_auction_admin());

-- ============================================================================
-- SECTION 6: CONFIRMED TEAMS SEED DATA (IDEMPOTENT)
-- Notice:
--   Only the five confirmed franchises, captains, tactical roles, and starting
--   purses are seeded here. Unconfirmed session labels, pool base prices,
--   and athlete rosters are NOT seeded and must be set up via administrator tools.
-- ============================================================================

INSERT INTO teams (name, short_code, captain_name, captain_role, initial_purse)
VALUES
  ('Ongole Guardians',   'OG',   'Akhil',     'Defender',   100000.00),
  ('Kadapa Blasters',    'KB',   'Dhanush',   'Forward',    100000.00),
  ('Vizag City FC',      'VCFC', 'Nani',      'Goalkeeper', 100000.00),
  ('Amaravati Emirates', 'AE',   'Prashanth', 'Forward',    100000.00),
  ('Godavari United',    'GU',   'Vijay',     'Midfielder', 100000.00)
ON CONFLICT (name) DO UPDATE SET
  short_code    = EXCLUDED.short_code,
  captain_name  = EXCLUDED.captain_name,
  captain_role  = EXCLUDED.captain_role,
  initial_purse = EXCLUDED.initial_purse;

-- ============================================================================
-- SECTION 7: ATOMIC PROCEDURAL RPC FUNCTIONS (TRUSTED SERVER-SIDE API)
-- Description:
--   Authoritative operations that execute with atomic transaction isolation,
--   row locks (FOR UPDATE), and audit logging.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 7.1. osl_assign_squad_member (Setup: Captains & Retained Players)
-- Rules:
--   - Assigns a captain or retained player to a team squad for a session.
--   - Cost is strictly ₹0.00.
--   - Player must have is_captain = true or is_retained = true matching acquisition_type.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_assign_squad_member(
  p_session_id UUID,
  p_team_id UUID,
  p_player_id UUID,
  p_acquisition_type squad_acquisition_type
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_player RECORD;
  v_team RECORD;
  v_squad_member_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can assign squad members.';
  END IF;

  IF p_acquisition_type NOT IN ('captain', 'retained') THEN
    RAISE EXCEPTION 'Invalid operation: osl_assign_squad_member is restricted to captain and retained assignments.';
  END IF;

  -- Lock player and team records
  SELECT * INTO v_player
  FROM public.players
  WHERE id = p_player_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player % not found.', p_player_id;
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  -- Validate player status flags
  IF p_acquisition_type = 'captain' AND NOT v_player.is_captain THEN
    RAISE EXCEPTION 'Player % is not flagged as a captain.', v_player.name;
  END IF;

  IF p_acquisition_type = 'retained' AND NOT v_player.is_retained THEN
    RAISE EXCEPTION 'Player % is not flagged as a retained player.', v_player.name;
  END IF;

  -- Insert into authoritative squad roster (cost is ₹0.00)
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
    p_player_id,
    p_acquisition_type,
    0.00,
    clock_timestamp()
  ) RETURNING id INTO v_squad_member_id;

  -- Record zero-cost audit allocation in purse ledger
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
    p_player_id,
    format('%s assignment: %s (₹0 against purse)', initcap(p_acquisition_type::text), v_player.name),
    clock_timestamp()
  );

  -- Record audit event
  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'squad_assigned',
    auth.uid(),
    jsonb_build_object(
      'squad_member_id', v_squad_member_id,
      'team_id', p_team_id,
      'player_id', p_player_id,
      'acquisition_type', p_acquisition_type
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'squad_member_id', v_squad_member_id,
    'player_name', v_player.name,
    'team_name', v_team.name,
    'cost', 0.00
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.2. osl_draw_next_player (Live Auction: Random Draw & FIFO Unsold)
-- Rules:
--   - Session must be 'live' and have NO active lot.
--   - In Pool A and Pool B: a player CANNOT be drawn again if any lot for that
--     player already exists in this session. Unsold players only return in 'unsold_final'.
--   - In 'unsold_final': selects regular-round unsold entries in strict FIFO unsold_order ASC.
--     Each unsold candidate receives exactly ONE clearance attempt. Once re-drawn,
--     their entry is consumed, preventing repeated-player and infinite loops.
--   - Future draw order is NEVER stored or exposed.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_draw_next_player(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_player_id UUID;
  v_base_price NUMERIC(12, 2);
  v_orig_base_price NUMERIC(12, 2);
  v_pool TEXT;
  v_lot_number INT;
  v_lot_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can draw auction lots.';
  END IF;

  -- Lock session record
  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found.', p_session_id;
  END IF;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot draw player: Auction session is not live (Current status: %)', v_session.status;
  END IF;

  -- Ensure no active lot is currently on the block
  IF EXISTS (
    SELECT 1 FROM public.auction_lots
    WHERE session_id = p_session_id AND outcome = 'active'
  ) THEN
    RAISE EXCEPTION 'An active lot is currently on the block. Settle or cancel it before drawing another.';
  END IF;

  -- Calculate next sequential lot number in this session
  SELECT coalesce(max(lot_number), 0) + 1 INTO v_lot_number
  FROM public.auction_lots
  WHERE session_id = p_session_id;

  -- STAGE 1 & 2: REGULAR POOL DRAWS (Random Without Replacement)
  IF v_session.active_stage IN ('pool_a', 'pool_b') THEN
    v_pool := CASE WHEN v_session.active_stage = 'pool_a' THEN 'Pool A' ELSE 'Pool B' END;

    -- Look up configured base price
    SELECT base_price INTO v_base_price
    FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = v_pool;

    IF v_base_price IS NULL THEN
      RAISE EXCEPTION 'Configuration missing: Base price not configured for % in session %.', v_pool, p_session_id;
    END IF;

    -- Select ONE random eligible player without replacement
    -- Mandatory Rule: Exclude captains, retained, players already in squads,
    -- AND ANY player who has already had a lot created in this session (sold or unsold).
    SELECT p.id INTO v_player_id
    FROM public.players p
    WHERE p.pool = v_pool::player_pool
      AND p.is_captain = false
      AND p.is_retained = false
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots al
        WHERE al.session_id = p_session_id
          AND al.player_id = p.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = p.id
      )
    ORDER BY random()
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_player_id IS NULL THEN
      RAISE EXCEPTION 'Pool exhaustion: No eligible unauctioned players remaining in %.', v_pool;
    END IF;

  -- STAGE 3: FINAL UNSOLD ROUND (Strict FIFO Order, Single-Clearance Opportunity)
  ELSIF v_session.active_stage = 'unsold_final' THEN
    v_pool := 'Unsold Final';

    -- Draw the next unconsumed regular-round unsold candidate in strict chronological FIFO unsold_order
    -- Rule: Once re-drawn into an 'Unsold Final' lot, that player's regular unsold entry is consumed.
    SELECT al.player_id, al.base_price INTO v_player_id, v_orig_base_price
    FROM public.auction_lots al
    WHERE al.session_id = p_session_id
      AND al.pool_at_draw IN ('Pool A', 'Pool B')
      AND al.outcome = 'unsold'
      -- Consume entry: Player must NOT already have been drawn into an 'Unsold Final' lot in this session
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots final_al
        WHERE final_al.session_id = p_session_id
          AND final_al.player_id = al.player_id
          AND final_al.pool_at_draw = 'Unsold Final'
      )
      -- Exclude if already assigned to a squad
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = al.player_id
      )
    ORDER BY al.unsold_order ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_player_id IS NULL THEN
      RAISE EXCEPTION 'Queue empty: No queued unsold players remaining for clearance.';
    END IF;

    -- Look up explicit Unsold Final base price if configured; otherwise carry over regular base price
    SELECT base_price INTO v_base_price
    FROM public.pool_configurations
    WHERE session_id = p_session_id AND pool_name = 'Unsold Final';

    IF v_base_price IS NULL THEN
      v_base_price := v_orig_base_price;
    END IF;

  ELSE
    RAISE EXCEPTION 'Cannot draw: Session stage % is not eligible for player draws.', v_session.active_stage;
  END IF;

  -- Create the new active lot
  INSERT INTO public.auction_lots (
    session_id,
    player_id,
    lot_number,
    pool_at_draw,
    outcome,
    base_price,
    current_bid,
    drawn_at
  ) VALUES (
    p_session_id,
    v_player_id,
    v_lot_number,
    v_pool,
    'active',
    v_base_price,
    v_base_price,
    clock_timestamp()
  ) RETURNING id INTO v_lot_id;

  -- Update session active lot
  UPDATE public.auction_sessions
  SET active_lot_id = v_lot_id,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  -- Record audit event
  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'lot_drawn',
    auth.uid(),
    jsonb_build_object(
      'lot_id', v_lot_id,
      'lot_number', v_lot_number,
      'player_id', v_player_id,
      'pool', v_pool,
      'base_price', v_base_price
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'lot_id', v_lot_id,
    'lot_number', v_lot_number,
    'player_id', v_player_id,
    'base_price', v_base_price
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.3. osl_record_bid (Live Auction: Bid Validation & Concurrency)
-- Rules:
--   - Session must be 'live' and lot must be the session's active lot.
--   - Resolves increment explicitly for Pool A, Pool B, and Unsold Final.
--     Rejects bid with error if increment is not configured for that pool.
--   - Verifies remaining purse balance with explicit non-null check.
--   - Updates current_bid and leading_team_id atomically.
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
  v_remaining_purse NUMERIC(12, 2);
  v_next_seq INT;
  v_bid_id UUID;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can record bids.';
  END IF;

  -- Lock lot record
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

  -- Lock and verify session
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

  -- Look up strict pool increment for the lot's exact pool_at_draw ('Pool A', 'Pool B', or 'Unsold Final')
  SELECT * INTO v_pool_config
  FROM public.pool_configurations
  WHERE session_id = v_lot.session_id AND pool_name = v_lot.pool_at_draw;

  IF NOT FOUND OR v_pool_config.min_bid_increment IS NULL THEN
    RAISE EXCEPTION 'Configuration missing: Minimum bid increment not configured for % in session %.',
      v_lot.pool_at_draw, v_lot.session_id;
  END IF;

  -- Lock and verify team
  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_team_id;
  END IF;

  -- Verify remaining purse explicitly (never allowing null comparisons)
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

  -- Validate bid amount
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

  -- Sequential bid sequence for this lot
  SELECT coalesce(max(bid_sequence), 0) + 1 INTO v_next_seq
  FROM public.bids
  WHERE lot_id = p_lot_id;

  -- Insert bid record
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

  -- Update lot state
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

-- ----------------------------------------------------------------------------
-- 7.4. osl_mark_lot_sold (Live Auction: Atomic Hammer Finalization)
-- Rules:
--   - Validates that the winner is the actual leading team and amount matches current_bid.
--   - Idempotent against double-clicks.
--   - Atomically settles lot, assigns squad membership, debits purse, clears
--     active lot, and writes audit event.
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
  v_remaining_purse NUMERIC(12, 2);
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can settle lots.';
  END IF;

  -- Lock lot record
  SELECT * INTO v_lot
  FROM public.auction_lots
  WHERE id = p_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot % not found.', p_lot_id;
  END IF;

  -- Idempotency check: Safe against duplicate submissions
  IF v_lot.outcome = 'sold' AND v_lot.winning_team_id = p_winning_team_id AND v_lot.final_price = p_final_price THEN
    RETURN jsonb_build_object('status', 'already_settled', 'lot_id', p_lot_id);
  END IF;

  IF v_lot.outcome <> 'active' THEN
    RAISE EXCEPTION 'Lot settlement rejected: Lot % is not active (Outcome: %)', p_lot_id, v_lot.outcome;
  END IF;

  -- Lock session record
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

  -- Verify winner corresponds to the accepted auction bidding outcome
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

  -- Lock team record
  SELECT * INTO v_team
  FROM public.teams
  WHERE id = p_winning_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', p_winning_team_id;
  END IF;

  -- Verify remaining purse explicitly
  SELECT remaining_purse INTO v_remaining_purse
  FROM public.team_purse_balances
  WHERE team_id = p_winning_team_id AND session_id = v_lot.session_id;

  IF v_remaining_purse IS NULL OR v_remaining_purse < p_final_price THEN
    RAISE EXCEPTION 'Financial violation: Team % has insufficient purse (₹%) for final price ₹%.',
      v_team.name, coalesce(v_remaining_purse, 0.00), p_final_price;
  END IF;

  -- 1. Settle lot
  UPDATE public.auction_lots
  SET outcome = 'sold',
      winning_team_id = p_winning_team_id,
      final_price = p_final_price,
      settled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_lot_id;

  -- 2. Authoritative squad assignment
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

  -- 3. Auditable purse ledger debit (is_credit = false)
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

  -- 4. Clear active lot from session
  UPDATE public.auction_sessions
  SET active_lot_id = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_lot.session_id;

  -- 5. Audit event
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
    'winner', v_team.name,
    'final_price', p_final_price
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.5. osl_mark_lot_unsold (Live Auction: Concurrency-Safe FIFO Order)
-- Rules:
--   - Caller must pass administrator authorization check before any return.
--   - Requested lot must exist.
--   - Safe idempotency: if already 'unsold', returns existing state without modifying order.
--   - Otherwise, lot must have outcome = 'active'.
--   - Locks auction_sessions with FOR UPDATE.
--   - Verifies session exists and status = 'live'.
--   - Verifies auction_sessions.active_lot_id exactly matches p_lot_id (rejects stale lots).
--   - Rejects if leading_team_id IS NOT NULL or accepted bids exist in bids table.
--   - Sequentially assigns next FIFO unsold_order, marks unsold, clears active_lot_id,
--     and records audit event within the transaction.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_mark_lot_unsold(p_lot_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_lot RECORD;
  v_session RECORD;
  v_next_unsold_order INT;
BEGIN
  -- 1. Administrator authorization check must occur first
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can settle lots.';
  END IF;

  -- 2. Lock and verify requested lot exists
  SELECT * INTO v_lot
  FROM public.auction_lots
  WHERE id = p_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot % not found.', p_lot_id;
  END IF;

  -- 3. Safe idempotent return if already unsold (does not re-assign unsold_order or modify history)
  IF v_lot.outcome = 'unsold' THEN
    RETURN jsonb_build_object('status', 'already_unsold', 'lot_id', p_lot_id);
  END IF;

  -- 4. Must currently be active
  IF v_lot.outcome <> 'active' THEN
    RAISE EXCEPTION 'Lot % is not active (Outcome: %)', p_lot_id, v_lot.outcome;
  END IF;

  -- 5. Lock associated auction session row
  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = v_lot.session_id
  FOR UPDATE;

  -- 6. Confirm session exists and status is 'live'
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found for lot %.', v_lot.session_id, p_lot_id;
  END IF;

  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot mark lot unsold: Session % is not live (Current status: %).',
      v_session.id, v_session.status;
  END IF;

  -- 7. Confirm lot is currently the active lot of this session
  IF v_session.active_lot_id IS NULL OR v_session.active_lot_id <> p_lot_id THEN
    RAISE EXCEPTION 'Cannot mark lot unsold: Lot % is not the currently active lot for session %.',
      p_lot_id, v_session.id;
  END IF;

  -- 8. Reject if leading team exists or accepted bids are recorded
  IF v_lot.leading_team_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.bids WHERE lot_id = p_lot_id) THEN
    RAISE EXCEPTION 'Cannot mark lot unsold: Lot % has accepted bids and a leading team. Lots with bids cannot be marked unsold.',
      p_lot_id;
  END IF;

  -- 9. Validation succeeded: calculate next FIFO sequence index for unsold candidates in this session
  SELECT coalesce(max(unsold_order), 0) + 1 INTO v_next_unsold_order
  FROM public.auction_lots
  WHERE session_id = v_lot.session_id AND outcome = 'unsold';

  -- Update lot outcome
  UPDATE public.auction_lots
  SET outcome = 'unsold',
      unsold_order = v_next_unsold_order,
      winning_team_id = NULL,
      final_price = NULL,
      settled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_lot_id;

  -- Clear active lot from session
  UPDATE public.auction_sessions
  SET active_lot_id = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_lot.session_id;

  -- Record audit event
  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    v_lot.session_id,
    'lot_unsold',
    auth.uid(),
    jsonb_build_object(
      'lot_id', p_lot_id,
      'lot_number', v_lot.lot_number,
      'player_id', v_lot.player_id,
      'unsold_order', v_next_unsold_order
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'lot_id', p_lot_id,
    'unsold_order', v_next_unsold_order
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.6. osl_transition_stage (Lifecycle: Strict Monotonic Transitions)
-- Rules:
--   - Valid transitions ONLY: pool_a -> pool_b -> unsold_final -> concluded.
--   - No skipping or backwards movement.
--   - Session status must be 'live' to perform stage transitions.
--   - Pool A must complete before Pool B.
--   - Pool B must complete before Unsold Final.
--   - All unsold candidates must have completed their final clearance attempt
--     before transition to 'concluded'.
--   - Transitions to 'concluded' atomically update session status to 'completed'.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_transition_stage(
  p_session_id UUID,
  p_next_stage session_stage
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_active_lot_exists BOOLEAN;
  v_remaining_pool_a INT;
  v_remaining_pool_b INT;
  v_remaining_unsold INT;
  v_new_status session_status;
BEGIN
  IF NOT is_auction_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only administrators can transition auction stages.';
  END IF;

  SELECT * INTO v_session
  FROM public.auction_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found.', p_session_id;
  END IF;

  -- Session status guard: require session to be live for auction stage transitions
  IF v_session.status <> 'live' THEN
    RAISE EXCEPTION 'Cannot transition auction stage: Session % is in "%" status (Must be "live" to transition stages).',
      p_session_id, v_session.status;
  END IF;

  -- Verify monotonic stage progression
  IF (v_session.active_stage = 'pool_a' AND p_next_stage <> 'pool_b') OR
     (v_session.active_stage = 'pool_b' AND p_next_stage <> 'unsold_final') OR
     (v_session.active_stage = 'unsold_final' AND p_next_stage <> 'concluded') OR
     (v_session.active_stage = 'concluded') THEN
    RAISE EXCEPTION 'Illegal stage transition: Cannot advance from % to %.',
      v_session.active_stage, p_next_stage;
  END IF;

  -- Block transition if a lot is actively on the block
  SELECT EXISTS (
    SELECT 1 FROM public.auction_lots
    WHERE session_id = p_session_id AND outcome = 'active'
  ) INTO v_active_lot_exists;

  IF v_active_lot_exists THEN
    RAISE EXCEPTION 'Cannot transition stage while a lot is actively on the auction block.';
  END IF;

  -- Validate stage prerequisites
  IF p_next_stage = 'pool_b' THEN
    SELECT count(*) INTO v_remaining_pool_a
    FROM public.players p
    WHERE p.pool = 'Pool A'
      AND p.is_captain = false
      AND p.is_retained = false
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots al
        WHERE al.session_id = p_session_id
          AND al.player_id = p.id
      );

    IF v_remaining_pool_a > 0 THEN
      RAISE EXCEPTION 'Cannot advance to Pool B: % Pool A players have not been processed.', v_remaining_pool_a;
    END IF;

  ELSIF p_next_stage = 'unsold_final' THEN
    SELECT count(*) INTO v_remaining_pool_b
    FROM public.players p
    WHERE p.pool = 'Pool B'
      AND p.is_captain = false
      AND p.is_retained = false
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots al
        WHERE al.session_id = p_session_id
          AND al.player_id = p.id
      );

    IF v_remaining_pool_b > 0 THEN
      RAISE EXCEPTION 'Cannot advance to Unsold Final: % Pool B players have not been processed.', v_remaining_pool_b;
    END IF;

  ELSIF p_next_stage = 'concluded' THEN
    -- Rule: All regular-round unsold players must have had their clearance attempt in Unsold Final
    SELECT count(*) INTO v_remaining_unsold
    FROM public.auction_lots al
    WHERE al.session_id = p_session_id
      AND al.pool_at_draw IN ('Pool A', 'Pool B')
      AND al.outcome = 'unsold'
      AND NOT EXISTS (
        SELECT 1 FROM public.auction_lots final_al
        WHERE final_al.session_id = p_session_id
          AND final_al.player_id = al.player_id
          AND final_al.pool_at_draw = 'Unsold Final'
          AND final_al.outcome IN ('sold', 'unsold')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.team_squad_members sm
        WHERE sm.session_id = p_session_id AND sm.player_id = al.player_id
      );

    IF v_remaining_unsold > 0 THEN
      RAISE EXCEPTION 'Cannot conclude auction: % unsold players have not completed their final clearance round.', v_remaining_unsold;
    END IF;

    v_new_status := 'completed';
  END IF;

  -- Default status remains unchanged unless concluding
  IF v_new_status IS NULL THEN
    v_new_status := v_session.status;
  END IF;

  -- Update stage and status
  UPDATE public.auction_sessions
  SET active_stage = p_next_stage,
      status = v_new_status,
      updated_at = clock_timestamp()
  WHERE id = p_session_id;

  INSERT INTO public.audit_events (session_id, event_type, actor_id, details)
  VALUES (
    p_session_id,
    'stage_transition',
    auth.uid(),
    jsonb_build_object(
      'from_stage', v_session.active_stage,
      'to_stage', p_next_stage,
      'new_status', v_new_status
    )
  );

  RETURN jsonb_build_object(
    'status', 'success',
    'previous_stage', v_session.active_stage,
    'new_stage', p_next_stage,
    'session_status', v_new_status
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- Section 7 Permissions: Revoke PUBLIC Execution & Grant to Authenticated
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION osl_assign_squad_member(UUID, UUID, UUID, squad_acquisition_type) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_assign_squad_member(UUID, UUID, UUID, squad_acquisition_type) TO authenticated;

REVOKE ALL ON FUNCTION osl_draw_next_player(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_draw_next_player(UUID) TO authenticated;

REVOKE ALL ON FUNCTION osl_record_bid(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_record_bid(UUID, UUID, NUMERIC) TO authenticated;

REVOKE ALL ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_mark_lot_sold(UUID, UUID, NUMERIC) TO authenticated;

REVOKE ALL ON FUNCTION osl_mark_lot_unsold(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_mark_lot_unsold(UUID) TO authenticated;

REVOKE ALL ON FUNCTION osl_transition_stage(UUID, session_stage) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_transition_stage(UUID, session_stage) TO authenticated;
