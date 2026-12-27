-- ============================================================================
-- OSL AUCTIONEER // Database Migration 027
-- File: database/migrations/027_pool_b_bid_increment_200.sql
-- Description:
--   Lowers Pool B minimum bid increment from ₹500 to ₹200 across:
--     1. `public.auction_setup_settings.pool_b_min_increment` (default & existing row)
--     2. `public.pool_configurations.min_bid_increment` for `pool_name = 'Pool B'`
--
--   Pool A minimum bid increment (₹500) is NOT modified.
--
--   Note:
--     Migration 025 (`osl_record_bid`) already enforces a ₹1 minimum increment
--     above the current highest bid, so both Pool A (+₹500 / +₹1,000) and
--     Pool B (+₹200 / +₹500) quick bids (as well as manual bids) are validated
--     atomically with `FOR UPDATE` locking and purse reserve protection.
--     Updating `pool_configurations` and `auction_setup_settings` keeps the DB
--     configuration consistent and also ensures compatibility with any older
--     environment still checking `min_bid_increment`.
--
-- Safety:
--   - Non-destructive, idempotent. Run in Supabase SQL Editor.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- 1. Update default column value and existing default setup row for Pool B
ALTER TABLE public.auction_setup_settings
  ALTER COLUMN pool_b_min_increment SET DEFAULT 200.00;

UPDATE public.auction_setup_settings
SET pool_b_min_increment = 200.00,
    updated_at = clock_timestamp()
WHERE id = 'default'
  AND pool_b_min_increment = 500.00;

-- 2. Update Pool B min_bid_increment in existing session pool configurations
--    (Leaves Pool A untouched at ₹500)
UPDATE public.pool_configurations
SET min_bid_increment = 200.00,
    updated_at = clock_timestamp()
WHERE pool_name = 'Pool B'
  AND min_bid_increment = 500.00;
