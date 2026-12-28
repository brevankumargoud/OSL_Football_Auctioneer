# Database Schema & Design

The OSL database runs on **Supabase PostgreSQL 15+**. The base schema is defined in `database/osl_schema.sql` and evolved sequentially through `database/migrations/001`–`027`.

---

## 1. Core Tables & Relationships

| Table | Purpose | Key Relationships / Notes |
| :--- | :--- | :--- |
| `public.app_admin_users` | Registry of authorized auction administrators (`auction_admin`, `super_admin`) | `user_id` PK → `auth.users(id) ON DELETE CASCADE` |
| `public.app_captain_users` | Registry binding Supabase Auth captain accounts to franchises | `user_id` PK → `auth.users(id) ON DELETE CASCADE`; unique `team_id` → `teams(id)`; unique `email` (Migration `018`) |
| `public.teams` | Dynamic franchise registry for **upcoming** auction setup | `is_active`, `captain_photo_path`, `logo_path`; active-only partial unique indexes on `name` and `short_code` (`WHERE is_active = true`, Migration `026`) |
| `public.session_teams` | Immutable per-session team participation & identity snapshots | Stores `team_name`, `short_code`, `captain_name`, `captain_role`, `captain_photo_path`, `logo_path` so edits/deletes in setup never alter active/historical sessions (Migrations `019`, `024`, `026`) |
| `public.auction_sessions` | Auction session lifecycle (`draft`, `setup`, `live`, `paused`, `completed`), `active_stage`, `initial_purse_per_team`, squad composition (`min_squad_size`, `min_pool_a_players`, `min_pool_b_players`, `exact_pool_a_allocation`) | `active_lot_id` → `auction_lots(id) ON DELETE SET NULL` |
| `public.pool_configurations` | Per-session `base_price` and `min_bid_increment` for `Pool A`, `Pool B`, `Pool A Unsold`, `Pool B Unsold`, `Unsold Final` | `session_id` → `auction_sessions(id) ON DELETE CASCADE`; Pool B default increment lowered to `200.00` (Migration `027`) |
| `public.auction_setup_settings` | Global upcoming setup settings (`id = 'default'`): `initial_purse_per_team`, squad composition defaults, `exact_pool_a_allocation`, and `pool_a_*` / `pool_b_*` price & increment defaults | Independent of active/completed sessions (Migrations `006`, `017`, `020`, `024`, `027`) |
| `public.staging_players` | Reusable Auction Setup roster for upcoming auctions | Isolated from live/historical `players`; case-insensitive unique name index (`uq_staging_players_name_ci`) |
| `public.players` | Session-specific auctionable players, captains, and retained players | `session_id` → `auction_sessions(id)`, `staging_player_id` → `staging_players(id) ON DELETE SET NULL`; unique `(session_id, lower(trim(name)))` (`uq_players_session_name_ci`) |
| `public.auction_lots` | Individual drawn lots (`active`, `sold`, `unsold`, `cancelled`, `pending`), `lot_number`, `pool_at_draw`, `unsold_order` | `session_id` → `auction_sessions(id)`, `player_id` → `players(id) ON DELETE RESTRICT`, `leading_team_id` / `winning_team_id` → `teams(id) ON DELETE RESTRICT` |
| `public.bids` | Chronological bid ledger per lot (`bid_sequence`, `bid_amount`, `placed_at`) | `lot_id` → `auction_lots(id) ON DELETE RESTRICT`, `team_id` → `teams(id) ON DELETE RESTRICT` |
| `public.team_squad_members` | Official per-session team roster (`captain`, `retained`, `auction`) | Unique `(session_id, player_id)`; references `auction_sessions`, `teams`, `players`, `auction_lots` |
| `public.purse_ledger` | Immutable financial ledger (`opening_balance`, `player_purchase`, `retention_allocation`, `manual_adjustment`) | References `auction_sessions`, `teams`, `auction_lots`, `players` |
| `public.audit_events` | Append-only administrative audit log | `session_id` → `auction_sessions(id) ON DELETE SET NULL`; protected by `trg_audit_events_immutable` |

---

## 2. Authoritative Views, Helpers & Triggers

- **`public.team_purse_balances`** (`WITH (security_invoker = true)`): Reads team identity strictly from `public.session_teams` snapshot columns (never mutable `public.teams` columns), uses `coalesce(s.initial_purse_per_team, t.initial_purse)` as `initial_purse`, and aggregates debits/credits from `purse_ledger` and roster counts from `team_squad_members`.
- **`public.osl_calculate_combined_reserve(...)` (8-arg, Migrations `020`, `021`, `023`):** Computes independent Pool A and Pool B reserve amounts with active-lot exclusion applied only to the candidate's pool, and phase-aware release:
  - `pool_a` / `pool_a_unsold`: Pool A reserve excludes 1 slot when active lot is `Pool A`; full Pool B requirement stays locked.
  - `pool_b` / `pool_b_unsold`: Pool A reserve is released (`₹0`); Pool B reserve excludes 1 slot when active lot is `Pool B`.
  - `unsold_final` / `concluded`: Both reserves are released (`₹0`).
- **`public.get_my_captain_profile()`** (Migration `018`): Trusted `SECURITY DEFINER` RPC returning the signed-in captain's `team_id` association.
- **`check_purse_balance_before_mutation()`** (Trigger on `purse_ledger`): Locks the team row and rejects any debit that would push remaining purse below `₹0` in that session.
- **`enforce_immutable_audit()`** (`trg_audit_events_immutable` on `audit_events`): Blocks all `UPDATE` and `DELETE` operations on `audit_events`, except `DELETE` executed by `osl_reset_entire_auction_data()` when `is_auction_admin()` is true and transaction-local `osl.allow_full_reset = 'true'` is set.
- **`set_updated_at()`**: Automatically updates `updated_at` timestamps on mutable tables.

---

## 3. Performance Indexes (Migration `022`)

- `idx_auction_lots_session_outcome_settled` on `auction_lots(session_id, outcome, settled_at DESC, lot_number DESC)`
- `idx_team_squad_members_session_team` on `team_squad_members(session_id, team_id)`
- `idx_purse_ledger_session_team` on `purse_ledger(session_id, team_id)`
- `idx_auction_lots_session_player_outcome` on `auction_lots(session_id, player_id, outcome)`

---

## 4. Key Lifecycles & RPCs

1. **Dynamic Team Management:** `osl_create_team`, `osl_update_team`, `osl_remove_team`, `osl_restore_team`, `osl_update_team_logo`, and `osl_update_team_captain_photo`. Creating or restoring a team in draft/setup sessions populates all `NOT NULL` `session_teams` snapshot columns (Migration `026`).
2. **Staging → Session Snapshot (`osl_create_and_start_session` / `osl_start_session`):** Clones `staging_players` into `public.players` with fresh UUIDs, snapshots active teams into `session_teams`, provisions captains (`₹0`), carries forward retained players (`₹0`), and copies `auction_setup_settings` (initial purse, squad composition, exact Pool A flag, pool prices/increments).
3. **Bidding & Undo (`osl_record_bid` & `osl_undo_last_bid`):**
   - `osl_record_bid` (Migration `025`) enforces opening bid ≥ base price, manual increment ≥ `₹1` above current highest bid, `FOR UPDATE` row locking, exact Pool A cap when enabled, and 8-arg phase-aware combined reserve checks.
   - `osl_undo_last_bid` (Migration `016`) atomically reverses only the most recent bid on an active lot with audit logging.
4. **Sale Validation (`osl_mark_lot_sold`):** Verifies the latest chronological bid in `public.bids` (`bid_sequence DESC`) matches `p_winning_team_id` and `p_final_price`, checks purse solvency & reserves, assigns the player to `team_squad_members`, and records a `player_purchase` debit in `purse_ledger`.
5. **Stop Session (`osl_stop_session`):** Cancels any active lot, marks remaining unauctioned players as `'unsold'`, and sets the session `completed` / `concluded`.
6. **Complete Wipe (`osl_reset_entire_auction_data`):** Deletes all auction/session/player/ledger/audit rows in strict FK order, resets teams, resets `auction_setup_settings` to defaults, and seeds one clean `'draft'` session while preserving `app_admin_users`.

---

## 5. Row Level Security (RLS)

- All public tables (`app_admin_users`, `app_captain_users`, `teams`, `session_teams`, `auction_sessions`, `pool_configurations`, `auction_setup_settings`, `staging_players`, `players`, `auction_lots`, `bids`, `team_squad_members`, `purse_ledger`, `audit_events`) have RLS enabled.
- Direct client-side writes on transactional and role-registry tables are blocked; mutations flow through admin-checked `SECURITY DEFINER` RPCs (`is_auction_admin()`).
- `public.staging_players` grants `SELECT` to `authenticated` users and `INSERT`/`UPDATE`/`DELETE` strictly to `is_auction_admin()`.
