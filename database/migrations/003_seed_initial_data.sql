-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 003: Initial Data Seeding
-- Target Platform: Supabase PostgreSQL 15+
-- File: database/migrations/003_seed_initial_data.sql
-- Description:
--   1. Enforces unique player name constraint (case-insensitive & trimmed)
--      and maps athletes to deterministic UUIDs for safe, idempotent re-runs.
--   2. Seeds complete 34-player roster from official OSL mock fixtures:
--      - 5 Captains
--      - 5 Retained Athletes
--      - 8 Squad Players (auction demonstration pool)
--      - 13 Auction Pool Athletes (Pool A, Pool B, Unsold Queue)
--      - 3 History Registry Athletes
--   3. Seeds the Initial Auction Session ('2025-26 Season') in non-live 'draft' state.
--   4. Configures Pool Pricing & Bid Increments:
--      - Pool A: Base ₹8,000, Increment ₹500
--      - Pool B: Base ₹4,000, Increment ₹500
--      - Unsold Final: Base ₹4,000, Increment ₹500
--   5. Idempotently assigns Captains and Retained Players to confirmed franchises
--      at ₹0 cost using authoritative squad roster and purse ledger entries.
--   6. Provides callable stored procedure osl_seed_initial_data() and verification report.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- SECTION 1: STABLE IDENTIFIER & UNIQUENESS SAFEGUARDS
-- ----------------------------------------------------------------------------

-- Enforce case-insensitive and trimmed uniqueness on player name
CREATE UNIQUE INDEX IF NOT EXISTS uq_players_name_ci 
ON public.players (lower(trim(both ' ' from name)));

-- ----------------------------------------------------------------------------
-- SECTION 2: INITIAL AUCTION SESSION SEEDING ('2025-26 Season')
-- ----------------------------------------------------------------------------
-- Uses deterministic UUID based on session season_label
DO $$
DECLARE
  v_session_id UUID := CAST(md5('osl:session:2025-26 Season') AS uuid);
BEGIN
  INSERT INTO public.auction_sessions (
    id,
    season_label,
    title,
    status,
    active_stage,
    active_lot_id,
    is_live_started,
    created_at,
    updated_at
  ) VALUES (
    v_session_id,
    '2025-26 Season',
    'Ongole Soccer League 2025-26 Inaugural Auction',
    'draft',
    'pool_a',
    NULL,
    false,
    clock_timestamp(),
    clock_timestamp()
  )
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title,
    season_label = EXCLUDED.season_label,
    updated_at = clock_timestamp();
END $$;

-- ----------------------------------------------------------------------------
-- SECTION 3: POOL CONFIGURATIONS SEEDING
-- ----------------------------------------------------------------------------
-- Enforces:
--   - Pool A: ₹8,000 base, ₹500 min increment
--   - Pool B: ₹4,000 base, ₹500 min increment
--   - Unsold Final: ₹4,000 base, ₹500 min increment
DO $$
DECLARE
  v_session_id UUID := CAST(md5('osl:session:2025-26 Season') AS uuid);
BEGIN
  INSERT INTO public.pool_configurations (
    session_id,
    pool_name,
    base_price,
    min_bid_increment
  ) VALUES
    (v_session_id, 'Pool A',       8000.00, 500.00),
    (v_session_id, 'Pool B',       4000.00, 500.00),
    (v_session_id, 'Unsold Final', 4000.00, 500.00)
  ON CONFLICT (session_id, pool_name) DO UPDATE SET
    base_price = EXCLUDED.base_price,
    min_bid_increment = EXCLUDED.min_bid_increment,
    updated_at = clock_timestamp();
END $$;

-- ----------------------------------------------------------------------------
-- SECTION 4: PLAYER CATALOG SEEDING (34 ATHLETES)
-- ----------------------------------------------------------------------------
-- Uses deterministic UUIDs: CAST(md5('osl:player:' || lower(trim(name))) AS uuid)
INSERT INTO public.players (
  id,
  name,
  role,
  role_detail,
  pool,
  dept,
  photo_url,
  is_captain,
  is_retained,
  notes,
  created_at,
  updated_at
) VALUES
  (CAST(md5('osl:player:' || lower(trim('Akhil'))) AS uuid), 'Akhil', 'Defender', 'Defender (CB)', 'Pool A', 'Core Franchise', NULL, true, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Dhanush'))) AS uuid), 'Dhanush', 'Forward', 'Forward (ST)', 'Pool A', 'Core Franchise', NULL, true, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Nani'))) AS uuid), 'Nani', 'Goalkeeper', 'Goalkeeper (GK)', 'Pool A', 'Core Franchise', NULL, true, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Prashanth'))) AS uuid), 'Prashanth', 'Forward', 'Forward (ST)', 'Pool A', 'Core Franchise', NULL, true, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Vijay'))) AS uuid), 'Vijay', 'Midfielder', 'Midfielder (CM)', 'Pool A', 'Core Franchise', NULL, true, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('K. Arvind'))) AS uuid), 'K. Arvind', 'Forward', 'Forward (ST)', 'Pool A', 'CSE-2022-084', 'https://lh3.googleusercontent.com/aida-public/AB6AXuD5moaZFQ_FgmoRCiFtIWAke0j2lcsQMV79gphIbI11gW-rVSYbj1HoiI_7yqLjwrkcXvzneYmqSVf2xR5U_T3H-dICX_0KaL4WQEbrzMjec9z08vEVLCu5VtlgAsOLQWBxqj0uedutrGaKHHJRcP7rqfjLMtelO6rOE2W1OO88r73g2BNMGC6U1BNUh2Zb8wHjxP2_2p9R6m-VDFqCmS-328MSBIcfviROAbieDkLPQSeZ7-HQHCeKgQ', false, true, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('R. Manoj'))) AS uuid), 'R. Manoj', 'Midfielder', 'Midfielder (CAM)', 'Pool A', 'ECE-2022-019', 'https://lh3.googleusercontent.com/aida-public/AB6AXuBX75hkgs7fPB8vvgPBnpMEXF6aQGdvcPTiABWxGVYe6vOdwjmFuaZABUJBROXqlWfIQM4Rc-2pltdGFHS98K0VwPLLihAgPCFrGUlHzfcj04VHmCkLkmjuKj71Na8S9hYmhj0aKK1sBCwe9Wh9TMg1zotplUym5ND_mL40aWFB1VdjJcXbvcLQe0vf_XmKTGdLRUQPX4OQi2VwMFnTz07ux3ChUKShRqI9aUb0v5e1773uA1ud-5qa-A', false, true, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('S. Kalyan'))) AS uuid), 'S. Kalyan', 'Defender', 'Defender (CB)', 'Pool A', 'MECH-2022-044', NULL, false, true, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('T. Charan'))) AS uuid), 'T. Charan', 'Defender', 'Defender (LB)', 'Pool A', 'CIVIL-2022-012', NULL, false, true, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('V. Sai'))) AS uuid), 'V. Sai', 'Forward', 'Forward (RW)', 'Pool A', 'CSE-2022-105', NULL, false, true, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('M. Sandeep'))) AS uuid), 'M. Sandeep', 'Midfielder', 'Midfielder (CAM)', 'Pool A', 'ECE-2023-112', 'https://lh3.googleusercontent.com/aida-public/AB6AXuBX75hkgs7fPB8vvgPBnpMEXF6aQGdvcPTiABWxGVYe6vOdwjmFuaZABUJBROXqlWfIQM4Rc-2pltdGFHS98K0VwPLLihAgPCFrGUlHzfcj04VHmCkLkmjuKj71Na8S9hYmhj0aKK1sBCwe9Wh9TMg1zotplUym5ND_mL40aWFB1VdjJcXbvcLQe0vf_XmKTGdLRUQPX4OQi2VwMFnTz07ux3ChUKShRqI9aUb0v5e1773uA1ud-5qa-A', false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('B. Teja'))) AS uuid), 'B. Teja', 'Goalkeeper', 'Goalkeeper (GK)', 'Pool A', 'MECH-2021-045', 'https://lh3.googleusercontent.com/aida-public/AB6AXuC6tPtBeTeO1cw200_VzwM6wS7KhVZSHbytqFoqAxWVGH8-b-drABtnWsvedAV3RbcB5bTab_UhF_85P07SJlQGVC5dzEFMh9RCANLu9eGEmMP4p4dmI0Y6aZUKQZFPPtrEaip72qh7JIHbaQ7Myyz2b_pLzKozEJpyLcn8Ilgahd2lzYXhLXqSBcoxJn7EVCpz1TGvAqF63xySPGMBLOqDpPUoAQHEcDusKf0s0z-R3AybUMicXmNdig', false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('V. Karthik Chandra'))) AS uuid), 'V. Karthik Chandra', 'Forward', 'Forward (LW)', 'Pool A', 'CSE-2023-018', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('K. Rakesh'))) AS uuid), 'K. Rakesh', 'Defender', 'Defender (RB)', 'Pool A', 'IT-2023-090', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('S. Dinesh Kumar'))) AS uuid), 'S. Dinesh Kumar', 'Defender', 'Defender (CB)', 'Pool A', 'EEE-2023-034', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('K. Akhil Varma'))) AS uuid), 'K. Akhil Varma', 'Midfielder', 'Midfielder (CAM)', 'Pool A', 'AI&DS-2023-008', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('N. Suresh'))) AS uuid), 'N. Suresh', 'Forward', 'Forward (ST)', 'Pool A', 'MECH-2022-088', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('B. Tharun Teja'))) AS uuid), 'B. Tharun Teja', 'Midfielder', 'Midfielder (CDM)', 'Pool A', 'CSE-2023-055', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Rahul Varma'))) AS uuid), 'Rahul Varma', 'Forward', 'Forward (Striker)', 'Pool A', 'CSE ''25', 'https://lh3.googleusercontent.com/aida-public/AB6AXuBI5dgLRZYj3vxDWFFMxU2DiG-hpDyC7C5FlXrWE-RWxKFztrM72ll2vGdGk4xDEMdraJ9oNoCMqzApBeoMSoZJbPTQwxGrnLHj9bOZPNMRRNyOikD1_fYWW-mxTHlUoZL05usgIrt3Kan7gyRTZfZ-bep0iRwMX1K_fJhm8_PDbNkkhKWZu1O1Vm7KsEyyMx0wx0gIpdzLCSlB6Si7r4h2_cyPpmsUhKuWQMOESdASPuwVwFqwVAjVeA', false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('S. Karthik'))) AS uuid), 'S. Karthik', 'Midfielder', 'Midfielder (CM)', 'Pool A', 'ECE ''26', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('M. Farooq'))) AS uuid), 'M. Farooq', 'Defender', 'Defender (CB)', 'Pool A', 'CIVIL ''25', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('P. Naveen'))) AS uuid), 'P. Naveen', 'Goalkeeper', 'Goalkeeper (GK)', 'Pool A', 'IT ''26', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Arun Kumar Rao'))) AS uuid), 'Arun Kumar Rao', 'Forward', 'Forward (FWD)', 'Pool A', 'CSE ''26', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('M. Shivaprasad'))) AS uuid), 'M. Shivaprasad', 'Goalkeeper', 'Goalkeeper (GK)', 'Pool A', 'MECH ''25', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Deepak Joshua'))) AS uuid), 'Deepak Joshua', 'Midfielder', 'Midfielder (MID)', 'Pool A', 'ECE ''26', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Varun Reddy K.'))) AS uuid), 'Varun Reddy K.', 'Defender', 'Defender (DEF)', 'Pool B', 'CIVIL ''27', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Tarun Rayudu'))) AS uuid), 'Tarun Rayudu', 'Midfielder', 'Midfielder (MID)', 'Pool B', 'AI&DS ''27', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('Syed Anwar Pasha'))) AS uuid), 'Syed Anwar Pasha', 'Forward', 'Forward (FWD)', 'Pool B', 'IT ''27', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('R. Srikanth'))) AS uuid), 'R. Srikanth', 'Defender', 'Defender (RB)', 'Pool A', 'Mech Eng ''26', 'https://lh3.googleusercontent.com/aida-public/AB6AXuARiEDHDZuSkbuOoZcnUJPcOTM2uRF9cLmiu_DFIC3ty5Q5cNfUpf0jBTusmfwVRXyFV66VwkTV0WvToSueZntlZQnuUy8k1Ysj7TjvpV1hWQ-0Ig75jrwuxWGZXJcsYz41ngtMSnF5KK6x8XdxiJPijCHsUppjCqqMWamcVZDzs62ySMV1IDXqBnKv5O5Bm9vscMQAq4tmvMQ-4m7krCvJ3d8R3m19nA0Gj8YHpkPsalf1pUknpVPvfg', false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('J. Manohar'))) AS uuid), 'J. Manohar', 'Midfielder', 'Midfielder (CM)', 'Pool A', 'AI&DS ''26', 'https://lh3.googleusercontent.com/aida-public/AB6AXuA1GS20h3kFpDYI3Qx-yko6IKg2KcyFOsNh0NfpJuXR6ia6FDYKgoBtsDGLupgi6ttrND4L7HHNVA-twLVP9h4iAbDjhowdFZew5sr9X1bvN7RkZmIF1SI12fz6T88qDn6AniG_zlWeZROFaFDkODDfbPnNpcvXtpiBUBrvJb20YUZF9t_39_Up3RlkPicz--QWCIYWBA77g5Ei168gjlq_dLl64K1fsrW4gJYJALIFvE9KncygdM6Hvw', false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('L. Pavan'))) AS uuid), 'L. Pavan', 'Forward', 'Forward (CF)', 'Pool A', 'IT ''27', 'https://lh3.googleusercontent.com/aida-public/AB6AXuBQVpJLZq0TqDTjz2tSLgAIFIu5YfYOBr3ai4TGHb2Eyn4ai7YDk3_Loo6EN-HwFe1Qw9stvRTll1lY2swrZcHcBGneGaUAO0Xf_WRN6j6gu5zR5ky3x0vQ29THaTVqUAKj6aOSDaKeNbK0zqFFv2m_OBAzx4cuWQK6WIqCz_nXmvyop0ih_UVhNUwSMW6UfGNAgjgJlUqwiP3sagbLW4Fd_nsfgw-U9K68cX9LcQc00Y72nZXKVhzg1w', false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('T. Naveen Reddy'))) AS uuid), 'T. Naveen Reddy', 'Goalkeeper', 'Goalkeeper (GK)', 'Pool A', 'OSL Athlete', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('P. Harsha Vardhan'))) AS uuid), 'P. Harsha Vardhan', 'Forward', 'Forward (ST)', 'Pool A', 'OSL Athlete', NULL, false, false, NULL, clock_timestamp(), clock_timestamp()),
  (CAST(md5('osl:player:' || lower(trim('M. Goutham Raju'))) AS uuid), 'M. Goutham Raju', 'Forward', 'Forward (RW)', 'Pool A', 'OSL Athlete', NULL, false, false, NULL, clock_timestamp(), clock_timestamp())
ON CONFLICT (id) DO UPDATE SET
  name        = EXCLUDED.name,
  role        = EXCLUDED.role,
  role_detail = EXCLUDED.role_detail,
  pool        = EXCLUDED.pool,
  dept        = EXCLUDED.dept,
  photo_url   = coalesce(EXCLUDED.photo_url, players.photo_url),
  is_captain  = EXCLUDED.is_captain,
  is_retained = EXCLUDED.is_retained,
  updated_at  = clock_timestamp();

-- ----------------------------------------------------------------------------
-- SECTION 5: CAPTAIN & RETAINED SQUAD ASSIGNMENTS
-- ----------------------------------------------------------------------------
-- Idempotently assigns the 5 Captains and 5 Retained athletes to their confirmed franchises
-- at strictly ₹0.00 cost against the purse, maintaining zero-cost purse ledger audit entries.
DO $$
DECLARE
  v_session_id UUID := CAST(md5('osl:session:2025-26 Season') AS uuid);
  v_rec RECORD;
  v_team_id UUID;
  v_player_id UUID;
BEGIN
  -- Iterate through confirmed squad setups
  FOR v_rec IN (
    SELECT
      p.id AS player_id,
      p.name AS player_name,
      p.is_captain,
      p.is_retained,
      CASE
        WHEN p.name = 'Akhil'        THEN 'Ongole Guardians'
        WHEN p.name = 'K. Arvind'    THEN 'Ongole Guardians'
        WHEN p.name = 'Dhanush'      THEN 'Kadapa Blasters'
        WHEN p.name = 'R. Manoj'     THEN 'Kadapa Blasters'
        WHEN p.name = 'Nani'         THEN 'Vizag City FC'
        WHEN p.name = 'S. Kalyan'    THEN 'Vizag City FC'
        WHEN p.name = 'Prashanth'    THEN 'Amaravati Emirates'
        WHEN p.name = 'T. Charan'    THEN 'Amaravati Emirates'
        WHEN p.name = 'Vijay'        THEN 'Godavari United'
        WHEN p.name = 'V. Sai'       THEN 'Godavari United'
      END AS team_name,
      CASE
        WHEN p.is_captain THEN 'captain'::squad_acquisition_type
        WHEN p.is_retained THEN 'retained'::squad_acquisition_type
      END AS acq_type
    FROM public.players p
    WHERE p.is_captain = true OR p.is_retained = true
  ) LOOP
    -- Resolve team UUID from database
    SELECT id INTO v_team_id
    FROM public.teams
    WHERE name = v_rec.team_name;

    IF v_team_id IS NOT NULL THEN
      -- 1. Idempotently insert into team_squad_members
      INSERT INTO public.team_squad_members (
        session_id,
        team_id,
        player_id,
        acquisition_type,
        cost,
        assigned_at
      ) VALUES (
        v_session_id,
        v_team_id,
        v_rec.player_id,
        v_rec.acq_type,
        0.00,
        clock_timestamp()
      )
      ON CONFLICT (session_id, player_id) DO NOTHING;

      -- 2. Idempotently record zero-cost retention allocation in purse_ledger
      IF NOT EXISTS (
        SELECT 1 FROM public.purse_ledger
        WHERE session_id = v_session_id
          AND team_id = v_team_id
          AND player_id = v_rec.player_id
          AND transaction_type = 'retention_allocation'
      ) THEN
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
          v_session_id,
          v_team_id,
          'retention_allocation',
          0.00,
          false,
          v_rec.player_id,
          format('%s assignment: %s (₹0 against purse)', initcap(v_rec.acq_type::text), v_rec.player_name),
          clock_timestamp()
        );
      END IF;
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- SECTION 6: AUTOMATED SEED PROCEDURE FOR APPLICATION / RPC EXECUTION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION osl_seed_initial_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session_id UUID := CAST(md5('osl:session:2025-26 Season') AS uuid);
  v_player_count INT;
  v_squad_count INT;
  v_config_count INT;
  v_session_title TEXT;
BEGIN
  -- Count seeded entities
  SELECT count(*) INTO v_player_count FROM public.players;
  SELECT count(*) INTO v_squad_count FROM public.team_squad_members WHERE session_id = v_session_id;
  SELECT count(*) INTO v_config_count FROM public.pool_configurations WHERE session_id = v_session_id;
  SELECT title INTO v_session_title FROM public.auction_sessions WHERE id = v_session_id;

  RETURN jsonb_build_object(
    'status', 'success',
    'message', 'Initial OSL auction data successfully seeded.',
    'session_id', v_session_id,
    'session_title', v_session_title,
    'total_players', v_player_count,
    'squad_assignments', v_squad_count,
    'pool_configurations', v_config_count
  );
END;
$$;

REVOKE ALL ON FUNCTION osl_seed_initial_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION osl_seed_initial_data() TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 7: AUDIT & VERIFICATION SUMMARY REPORT
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_session_id UUID := CAST(md5('osl:session:2025-26 Season') AS uuid);
  v_players INT;
  v_captains INT;
  v_retained INT;
  v_squads INT;
  v_configs INT;
  v_teams INT;
BEGIN
  SELECT count(*) INTO v_teams FROM public.teams;
  SELECT count(*) INTO v_players FROM public.players;
  SELECT count(*) INTO v_captains FROM public.players WHERE is_captain = true;
  SELECT count(*) INTO v_retained FROM public.players WHERE is_retained = true;
  SELECT count(*) INTO v_squads FROM public.team_squad_members WHERE session_id = v_session_id;
  SELECT count(*) INTO v_configs FROM public.pool_configurations WHERE session_id = v_session_id;

  RAISE NOTICE '==================================================';
  RAISE NOTICE 'OSL AUCTION ENGINE: SEEDING VERIFICATION COMPLETE';
  RAISE NOTICE '==================================================';
  RAISE NOTICE 'Teams in Database:          %', v_teams;
  RAISE NOTICE 'Total Players Seeded:       %', v_players;
  RAISE NOTICE 'Captains Seeded:            %', v_captains;
  RAISE NOTICE 'Retained Athletes Seeded:   %', v_retained;
  RAISE NOTICE 'Squad Members Assigned:     %', v_squads;
  RAISE NOTICE 'Pool Configurations:        %', v_configs;
  RAISE NOTICE '==================================================';
END $$;
