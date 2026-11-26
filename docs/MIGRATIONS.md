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

> [!IMPORTANT]
> Never re-run `003_seed_initial_data.sql` on an active/reset database unless you intentionally want to re-seed the initial sample dataset. Also note that `008_post_attempt2_fixes.sql` runs `ALTER TYPE session_stage ADD VALUE IF NOT EXISTS ...`, which PostgreSQL requires to execute outside an explicit `BEGIN ... COMMIT` transaction block.

---

## 2. Migration Inventory (001–015)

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

---

## 3. Authoring New Migrations Safely

1. Never edit or delete historical migrations `001`–`015`; always create the next sequential file (`016_*.sql`).
2. Keep `SECURITY DEFINER` functions pinned to `SET search_path = public, auth, pg_temp`.
3. Include `IF NOT is_auction_admin() THEN RAISE EXCEPTION ...` inside admin RPCs and pair them with `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`.
4. Include explicit `WHERE` clauses on full-table `UPDATE`/`DELETE` statements to satisfy `pg-safeupdate`.
