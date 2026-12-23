-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 022
-- File: database/migrations/022_performance_indexes.sql
-- Description:
--   Additive, non-destructive composite indexes to accelerate hot live-auction
--   and history queries identified in the Phase 1 Performance Audit:
--   1. `auction_lots(session_id, outcome, settled_at DESC, lot_number DESC)`
--      for GET /api/lots/history and active-lot lookup.
--   2. `team_squad_members(session_id, team_id)`
--      for squad-count aggregations in osl_record_bid & osl_mark_lot_sold.
--   3. `purse_ledger(session_id, team_id)`
--      for team_purse_balances view grouping per session/team.
--   4. `auction_lots(session_id, player_id, outcome)`
--      for NOT EXISTS eligibility checks in osl_draw_next_player.
--
-- Note: Safe and idempotent (`IF NOT EXISTS`). Apply manually in Supabase SQL
--       Editor after confirming query plans with EXPLAIN ANALYZE.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_auction_lots_session_outcome_settled
  ON public.auction_lots (session_id, outcome, settled_at DESC, lot_number DESC);

CREATE INDEX IF NOT EXISTS idx_auction_lots_session_player_outcome
  ON public.auction_lots (session_id, player_id, outcome);

CREATE INDEX IF NOT EXISTS idx_squad_members_session_team
  ON public.team_squad_members (session_id, team_id);

CREATE INDEX IF NOT EXISTS idx_purse_ledger_session_team
  ON public.purse_ledger (session_id, team_id);
