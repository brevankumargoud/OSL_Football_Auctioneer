# Database Schema & Design

The OSL database runs on **Supabase PostgreSQL 15+**. The base schema is defined in `database/osl_schema.sql` and evolved sequentially through `database/migrations/001`–`015`.

---

## 1. Core Tables & Relationships

| Table | Purpose | Key Relationships / Notes |
| :--- | :--- | :--- |
| `public.app_admin_users` | Registry of authorized auction administrators | `user_id` PK → `auth.users(id) ON DELETE CASCADE` |
| `public.teams` | Participating franchises (5 slots) and captain metadata | Unique `name`, unique `short_code`, `initial_purse >= 0` |
| `public.auction_sessions` | Auction session lifecycle (`draft`, `setup`, `live`, `paused`, `completed`), `active_stage`, `initial_purse_per_team` | `active_lot_id` → `auction_lots(id) ON DELETE SET NULL` |
| `public.pool_configurations` | Per-session `base_price` and `min_bid_increment` for `Pool A`, `Pool B`, `Pool A Unsold`, `Pool B Unsold`, `Unsold Final` | `session_id` → `auction_sessions(id) ON DELETE CASCADE` |
| `public.auction_setup_settings` | Global pre-auction `initial_purse_per_team` setting (`id = 'default'`) | Independent of running live sessions |
| `public.staging_players` | Reusable Auction Setup roster for upcoming auctions | Isolated from live/historical `players`; case-insensitive unique name index (`uq_staging_players_name_ci`) |
| `public.players` | Session-specific auctionable players, captains, and retained players | `session_id` → `auction_sessions(id)`, `staging_player_id` → `staging_players(id) ON DELETE SET NULL`; unique `(session_id, lower(trim(name)))` (`uq_players_session_name_ci`) |
| `public.auction_lots` | Individual drawn lots (`active`, `sold`, `unsold`, `cancelled`, `pending`), `lot_number`, `pool_at_draw`, `unsold_order` | `session_id` → `auction_sessions(id)`, `player_id` → `players(id) ON DELETE RESTRICT`, `leading_team_id` / `winning_team_id` → `teams(id) ON DELETE RESTRICT` |
| `public.bids` | Chronological bid ledger per lot (`bid_sequence`, `bid_amount`, `placed_at`) | `lot_id` → `auction_lots(id) ON DELETE RESTRICT`, `team_id` → `teams(id) ON DELETE RESTRICT` |
| `public.team_squad_members` | Official per-session team roster (`captain`, `retained`, `auction`) | Unique `(session_id, player_id)`; references `auction_sessions`, `teams`, `players`, `auction_lots` |
| `public.purse_ledger` | Immutable financial ledger (`opening_balance`, `player_purchase`, `retention_allocation`, `manual_adjustment`) | References `auction_sessions`, `teams`, `auction_lots`, `players` |
| `public.audit_events` | Append-only administrative audit log | `session_id` → `auction_sessions(id) ON DELETE SET NULL`; protected by `trg_audit_events_immutable` |

---

## 2. Authoritative Views & Triggers

- **`public.team_purse_balances`** (`WITH (security_invoker = true)`): Cross-joins `teams` × `auction_sessions`, using `coalesce(s.initial_purse_per_team, t.initial_purse)` as `initial_purse`, and aggregates debits/credits from `purse_ledger` and roster counts from `team_squad_members`.
- **`check_purse_balance_before_mutation()`** (Trigger on `purse_ledger`): Locks the team row and rejects any debit that would push a team's remaining purse below `₹0` in that session.
- **`enforce_immutable_audit()`** (`trg_audit_events_immutable` on `audit_events`): Blocks all `UPDATE` and `DELETE` operations on `audit_events`, except `DELETE` executed by `osl_reset_entire_auction_data()` when `is_auction_admin()` is true and transaction-local `osl.allow_full_reset = 'true'` is set.
- **`set_updated_at()`**: Automatically updates `updated_at` timestamps on mutable tables.

---

## 3. Session Isolation & Player Lifecycle

1. **Staging (`public.staging_players`):** Admins add, edit, move between `Pool A` / `Pool B`, or delete staged players in Auction Setup without touching past sessions.
2. **Session Initialization (`osl_create_and_start_session` / `osl_start_session`):** Clones `staging_players` into `public.players` with fresh `gen_random_uuid()` IDs scoped to the new `session_id`, provisions session-scoped captain rows (`₹0`), carries forward retained players (`₹0`), and snapshots `auction_setup_settings.initial_purse_per_team`.
3. **Stage Progression (`osl_transition_stage` & `osl_draw_next_player`):** Enforces `pool_a` → (`pool_a_unsold` if any Pool A unsold exist) → `pool_b` → (`pool_b_unsold` if any Pool B unsold exist) → `concluded`.
4. **Sale Validation (`osl_mark_lot_sold`):** Verifies the latest chronological bid in `public.bids` (`bid_sequence DESC`) matches `p_winning_team_id` and `p_final_price`, checks purse solvency, assigns the player to `team_squad_members`, and records a `player_purchase` debit in `purse_ledger`.
5. **Stop Session (`osl_stop_session`):** Cancels any active lot, inserts `'unsold'` `auction_lots` records for all remaining unauctioned players in the session, and marks the session `completed` / `concluded`.
6. **Complete Wipe (`osl_reset_entire_auction_data`):** Deletes all auction/session/player/ledger/audit rows in strict FK order, resets `teams` to `Team 1`–`Team 5`, resets `auction_setup_settings` to `100000.00`, and seeds one clean `'draft'` session while preserving `app_admin_users`.

---

## 4. Row Level Security (RLS)

- `app_admin_users`, `teams`, `auction_sessions`, `pool_configurations`, `auction_setup_settings`, `staging_players`, `players`, `auction_lots`, `bids`, `team_squad_members`, `purse_ledger`, and `audit_events` all have RLS enabled.
- Direct client-side writes on transactional tables (`auction_lots`, `bids`, `purse_ledger`, `team_squad_members`) are restricted; mutations flow through admin-checked `SECURITY DEFINER` RPCs (`is_auction_admin()`).
- `public.staging_players` grants `SELECT` to `authenticated` users and `INSERT`/`UPDATE`/`DELETE` strictly to `is_auction_admin()`.
