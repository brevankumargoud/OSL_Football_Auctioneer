# Database Migrations

OSL maintains a sequential, append-only SQL migration history in `database/migrations/` built on top of `database/osl_schema.sql`.

---

## 1. Execution Order

Apply files in this exact order on a fresh database (e.g., via the Supabase SQL Editor):

1. `database/osl_schema.sql`
2. `database/migrations/001_session_lifecycle_and_fixes.sql`
3. `database/migrations/002_team_management.sql`
4. `database/migrations/003_seed_initial_data.sql`
5. `database/migrations/004_bid_history_sale_validation.sql`
6. `database/migrations/005_team_initial_purse_and_storage.sql`
7. `database/migrations/006_global_initial_purse.sql`
8. `database/migrations/007_attempt2_retained_sessions_emergency.sql`
9. `database/migrations/008_post_attempt2_fixes.sql`
10. `database/migrations/009_session_isolated_players.sql`
11. `database/migrations/010_complete_auction_reset.sql`
12. `database/migrations/011_safeupdate_where_clauses.sql`
13. `database/migrations/012_audit_reset_trigger_guard.sql`
14. `database/migrations/013_stop_auction_session.sql`
15. `database/migrations/014_stop_session_mark_remaining_unsold.sql`
16. `database/migrations/015_friendly_duplicate_guards.sql`
17. `database/migrations/016_squad_composition_and_undo_bid.sql`
18. `database/migrations/017_setup_squad_composition.sql`
19. `database/migrations/018_captain_auth_and_photos.sql`
20. `database/migrations/019_team_logos_and_dynamic_teams.sql`
21. `database/migrations/020_pool_a_exact_allocation_and_reserve_fix.sql`
22. `database/migrations/021_phase_aware_reserve_lifecycle.sql`
23. `database/migrations/022_performance_indexes.sql`
24. `database/migrations/023_fix_combined_reserve_overload.sql`
25. `database/migrations/024_session_snapshot_isolation.sql`
26. `database/migrations/025_allow_one_rupee_manual_bid_increment.sql`
27. `database/migrations/026_fix_team_creation_and_session_scoped_uniqueness.sql`
28. `database/migrations/027_pool_b_bid_increment_200.sql`

> [!IMPORTANT]
> Never re-run `003_seed_initial_data.sql` on an active/reset database unless you intentionally want to re-seed the initial sample dataset. Also note that `008_post_attempt2_fixes.sql` runs `ALTER TYPE session_stage ADD VALUE IF NOT EXISTS ...`, which PostgreSQL requires to execute outside an explicit `BEGIN ... COMMIT` transaction block.

---

## 2. Migration Inventory (001–027)

| File | Purpose & Key Changes |
| :--- | :--- |
| `001_session_lifecycle_and_fixes.sql` | Adds `osl_start_session`, `osl_pause_session`, `osl_resume_session`; hardens `osl_record_bid` increment fallback for `Unsold Final`; enforces `REVOKE`/`GRANT` and audit logging. |
| `002_team_management.sql` | Adds `osl_update_team(UUID, TEXT, TEXT, player_role)` for admin team/captain updates with duplicate-name checks and audit events. |
| `003_seed_initial_data.sql` | Enforces `uq_players_name_ci` (later superseded by `010`), seeds the inaugural `'2025-26 Season'` draft session, default pool configs, 34 initial players, and captain/retained assignments. |
| `004_bid_history_sale_validation.sql` | Hardens `osl_mark_lot_sold` to verify that the latest bid in `public.bids` (`bid_sequence DESC`) matches `p_winning_team_id` and `p_final_price` in the same transaction. |
| `005_team_initial_purse_and_storage.sql` | Adds `photo_path TEXT` to `public.players` and admin-only Storage RLS policies on `storage.objects` for the `player-photos` bucket. |
| `006_global_initial_purse.sql` | Creates `public.auction_setup_settings`, adds `initial_purse_per_team` to `auction_sessions`, updates `osl_start_session` to apply setup's purse, and restores 4-param `osl_update_team`. |
| `007_attempt2_retained_sessions_emergency.sql` | Isolates per-session purse in `team_purse_balances` & `check_purse_balance_before_mutation()`; adds `osl_add_retained_player`, `osl_create_and_start_session`, and initial `osl_emergency_remove_staged_players`. |
| `008_post_attempt2_fixes.sql` | Adds `pool_a_unsold` and `pool_b_unsold` to `session_stage`; updates `pool_configurations`/`auction_lots` constraints, `osl_draw_next_player`, `osl_record_bid`, `osl_transition_stage`, and `osl_emergency_remove_staged_players`; adds `osl_remove_retained_player`. |
| `009_session_isolated_players.sql` | Creates `public.staging_players` with RLS; adds `session_id` and `staging_player_id` to `public.players` with idempotent backfill; updates `osl_start_session`, `osl_create_and_start_session`, `osl_draw_next_player`, `osl_transition_stage`, and `osl_emergency_remove_staged_players`. |
| `010_complete_auction_reset.sql` | Replaces `uq_players_name_ci` with session-scoped `uq_players_session_name_ci` + `uq_staging_players_name_ci`; updates `osl_create_and_start_session` to auto-provision captains; adds `osl_reset_entire_auction_data()`. |
| `011_safeupdate_where_clauses.sql` | Adds explicit `WHERE` clauses (`WHERE id IS NOT NULL`, `WHERE active_lot_id IS NOT NULL`) to `osl_emergency_remove_staged_players` and `osl_reset_entire_auction_data` for Supabase `pg-safeupdate` compatibility. |
| `012_audit_reset_trigger_guard.sql` | Updates `enforce_immutable_audit()` to permit `DELETE` only for `is_auction_admin()` with transaction-local `osl.allow_full_reset = 'true'`, and deletes `audit_events` before `auction_sessions` in `osl_reset_entire_auction_data()`. |
| `013_stop_auction_session.sql` | Adds `osl_stop_session(p_session_id UUID)` to conclude an active/paused session and cancel any active lot while preserving settled records. |
| `014_stop_session_mark_remaining_unsold.sql` | Updates `osl_stop_session` to insert `'unsold'` `auction_lots` rows for all remaining unauctioned players in the session when stopped. |
| `015_friendly_duplicate_guards.sql` | Adds explicit staged-vs-captain, captain-vs-captain, and retained-vs-player conflict checks inside `osl_create_and_start_session`. |
| `016_squad_composition_and_undo_bid.sql` | Adds `min_squad_size`, `min_pool_a_players`, and `min_pool_b_players` to `auction_sessions`; adds `osl_calculate_reserved_purse`, `osl_update_squad_composition`, and `osl_undo_last_bid`; hardens `osl_record_bid` and `osl_mark_lot_sold` with Pool B reserve protection. |
| `017_setup_squad_composition.sql` | Adds squad composition columns to `auction_setup_settings` and adds `osl_save_setup_squad_composition` so upcoming squad rules can be edited independently of historical sessions. |
| `018_captain_auth_and_photos.sql` | Creates `public.app_captain_users` with strict RLS, adds `get_my_captain_profile()`, adds `captain_photo_path` to `public.teams` and `team_purse_balances`, and adds `osl_update_team_captain_photo`. |
| `019_team_logos_and_dynamic_teams.sql` | Adds `logo_path` and `is_active` to `public.teams`, introduces `public.session_teams`, and adds dynamic team management RPCs (`osl_create_team`, `osl_remove_team`, `osl_restore_team`, `osl_update_team_logo`). |
| `020_pool_a_exact_allocation_and_reserve_fix.sql` | Fixes combined reserve bug where flexible slots folded into Pool B; adds `exact_pool_a_allocation` to `auction_sessions` and `auction_setup_settings`; adds `osl_calculate_combined_reserve(...)` (7-arg); enforces exact Pool A cap in `osl_record_bid` and `osl_mark_lot_sold`. |
| `021_phase_aware_reserve_lifecycle.sql` | Replaces combined reserve logic with 8-arg phase-aware `osl_calculate_combined_reserve(..., p_session_stage)` releasing Pool A reserve in Pool B and releasing both in `unsold_final` / `concluded`. |
| `022_performance_indexes.sql` | Adds 4 non-destructive composite indexes on `auction_lots`, `team_squad_members`, and `purse_ledger` for hot live-auction and history queries. |
| `023_fix_combined_reserve_overload.sql` | Drops the obsolete 7-arg `osl_calculate_combined_reserve` overload and updates `osl_update_squad_composition` to pass all 8 args explicitly. |
| `024_session_snapshot_isolation.sql` | Adds immutable snapshot columns (`team_name`, `short_code`, `captain_name`, `captain_role`, `captain_photo_path`, `logo_path`) to `session_teams`, updates `team_purse_balances` to read strictly from snapshots, adds upcoming pool defaults to `auction_setup_settings`, and updates `osl_remove_team`. |
| `025_allow_one_rupee_manual_bid_increment.sql` | Updates `osl_record_bid` to allow manual increments ≥ `₹1` above the current highest bid while preserving `FOR UPDATE` locking and 8-arg phase-aware reserve checks. |
| `026_fix_team_creation_and_session_scoped_uniqueness.sql` | Populates `NOT NULL` `session_teams` snapshot columns in `osl_create_team` and `osl_restore_team`, and scopes team name / short-code uniqueness to `is_active = true`. |
| `027_pool_b_bid_increment_200.sql` | Lowers Pool B `min_bid_increment` default from `₹500` to `₹200` in `auction_setup_settings` and `pool_configurations` without modifying Pool A (`₹500`). |

---

## 3. Authoring New Migrations Safely

1. Never edit or delete historical migrations `001`–`027`; always create the next sequential file (`028_*.sql`).
2. Keep `SECURITY DEFINER` functions pinned to `SET search_path = public, auth, pg_temp`.
3. Include `IF NOT is_auction_admin() THEN RAISE EXCEPTION ...` inside admin RPCs and pair them with `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`.
4. Avoid changing the parameter count of an existing function with `CREATE OR REPLACE FUNCTION` without dropping the old signature (prevents overload ambiguity like Migration `023`).
5. Include explicit `WHERE` clauses on full-table `UPDATE`/`DELETE` statements to satisfy `pg-safeupdate`.
