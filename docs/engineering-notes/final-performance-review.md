# OSL Performance Optimization — Final Pre-Commit Engineering Review

**Date:** 2026-12-23
**Branch:** `dev` (based on `d4114b7`)
**Commit / Deploy Status:** Not committed, not pushed, not deployed (per restrictions).

---

## 1. Executive Verdict

**COMMIT READINESS: APPROVED (GO — Ready to Commit & Deploy to Preview/Staging for Live Benchmarking)**

All Phase 2 optimizations (`PERF-01`–`PERF-08`, `PERF-11`, `PERF-12`, `PERF-14`) preserve PostgreSQL transactional locks, RLS boundaries, purse/reserve enforcement, and authentication guarantees. One **Medium** defect (silent empty-array fallback in `handleGetBootstrap` on core query failure) was discovered and fixed during this review. **Production `< 1,000 ms` SLA targets are NOT yet declared achieved** — live Chrome DevTools + `Server-Timing` measurements after deployment are still required.

---

## 2. Findings Summary (Classified by Severity)

| ID | Severity | Area | Finding | Resolution |
| --- | --- | --- | --- | --- |
| **F-01** | **Medium** | `bootstrapRoutes.ts` | Core query failures (`balances`, `squads`, `players`, `history`, `poolConfigs`) were silently coerced to `[]`, risking blank UI state instead of error handling. | **Fixed** — `handleGetBootstrap` now returns the failing HTTP status & error message loudly for all 5 required sections while keeping `activeLot`, `stagingPlayers`, and `setupSettings` gracefully optional (matching prior `AuctionContext` behavior). |
| **F-02** | **Low** | `bootstrapRoutes.ts` | Inside `GET /api/bootstrap`, `pool_configurations` is still queried 3× in parallel (by `handleGetPlayers`, `handleGetPlayers('staging')`, and `handleGetPoolConfigurations`). | **Acceptable for now** — parallelized inside 1 Vercel invocation (no extra RTT). Can pass shared `poolConfigs` in a follow-up cleanup if `Server-Timing: db` shows overhead. |
| **F-03** | **Low** | `db.ts` vs `auth.ts` | `authClientCache` TTL (30s) is 10s longer than `authVerificationCache` TTL (20s). | **Safe** — clients are keyed strictly by `SHA-256(token)` with `persistSession: false`; PostgREST/PG independently validates the Bearer JWT on every request. |
| **F-04** | **Low** | `AuctionContext.tsx` | `APPLY_LOT_SOLD` / `APPLY_LOT_UNSOLD` rely on local `state.activeLot` snapshot for `historyItem` metadata; if `activeLot` were absent or stale (`already_settled` / `already_unsold`), it cleanly falls back to `loadDatabaseData(true)`. | **Safe** — fallback path guarantees consistency. |
| **F-05** | **Low** | `022_performance_indexes.sql` | Uses `CREATE INDEX IF NOT EXISTS` (brief write lock during creation on large tables). | **Documented** — safe on small OSL tables; recommend `CONCURRENTLY` outside transaction block if tables grow large. |

**Critical defects:** **None (0).**
**High defects:** **None (0).**

---

## 3. Security Review
- **Token verification cache (`src/server/auth.ts`):**
  - Keyed by `SHA-256(token)` (raw JWT never stored in cache key or logs).
  - Bounded to `256` entries with expired-entry pruning and oldest-key eviction.
  - TTL strictly capped at `20s` and `min(now + 20s, jwt.exp)` — expired tokens return `null` and are never cached.
  - Failed/invalid auth attempts are never cached.
  - **Defense-in-depth intact:** Every write RPC (`osl_draw_next_player`, `osl_record_bid`, `osl_undo_last_bid`, `osl_mark_lot_sold`, `osl_mark_lot_unsold`) still executes `is_auction_admin()` inside PostgreSQL.
- **Database client reuse (`src/server/db.ts`):**
  - `getAuthenticatedServerSupabase(token)` keys cached clients by `SHA-256(token)` with `persistSession: false` and `autoRefreshToken: false`. Cross-user session leakage is impossible.
- **Observability (`src/server/router.ts`, `src/server/timing.ts`):**
  - `Server-Timing` emits only numeric durations (`total`, `auth`, `db`) and `cache-hit` descriptor.
  - Structured JSON logs omit query strings, headers, tokens, emails, and request bodies.

---

## 4. Data Consistency & Transactional Integrity Review
- **Draw (`POST /api/lots/draw`):** Calls `osl_draw_next_player` directly (`FOR UPDATE` lock on session, partial unique index `idx_one_active_lot_per_session`). Draft/setup auto-start preserved via regex match on `Current status: (draft|setup)`, retrying draw and returning updated `session`.
- **Bid (`POST /api/lots/:id/bid`):** `osl_record_bid` preserves row locks, `session_teams` check, `exact_pool_a_allocation`, and phase-aware reserve enforcement. Response includes `bid` + `activeLotUpdate`.
- **Undo (`POST /api/lots/:id/undo-bid`):** `osl_undo_last_bid` atomically reverses last bid and logs audit event. When undoing the opening bid (`restored_team_id === null`), `leadingTeamId`/`leadingTeamName` clear to `null` and `currentBid` restores to `base_price`.
- **Sold / Unsold (`POST /api/lots/:id/sold`, `/unsold`):** Redundant pre-flight `SELECT` removed; RPCs perform authoritative validation under `FOR UPDATE` locks and return `already_settled` / `already_unsold` idempotently. Client applies targeted deltas (`teams`, `players`, `squadPlayers`, `history`, `poolAUnsoldQueue`/`poolBUnsoldQueue`, `unsoldQueue`).
- **Player CRUD:** `createPlayer`, `updatePlayer`, `deletePlayer` preserve `findStagingNameConflict()` and Storage cleanup, patching `stagingPlayers` directly.
- **Bootstrap Parity:** `GET /api/bootstrap` returns all original fields (`session`, `balances`, `squads`, `activeLot`, `players`, `stagingPlayers`, `history`, `unsoldQueue`, `poolAUnsoldQueue`, `poolBUnsoldQueue`, `poolConfigs`, `setupSettings`).

---

## 5. Database Migration Review (`022_performance_indexes.sql`)
All 4 indexes are additive, idempotent, and directly justified by live query patterns:
1. `idx_auction_lots_session_outcome_settled(session_id, outcome, settled_at DESC, lot_number DESC)` — matches `GET /api/lots/history`.
2. `idx_auction_lots_session_player_outcome(session_id, player_id, outcome)` — matches `NOT EXISTS` checks in `osl_draw_next_player`.
3. `idx_squad_members_session_team(session_id, team_id)` — matches squad-count aggregations in `osl_record_bid` & `osl_mark_lot_sold`.
4. `idx_purse_ledger_session_team(session_id, team_id)` — matches `team_purse_balances` grouping.

*Recommendation:* Run read-only `EXPLAIN ANALYZE` in Supabase SQL Editor before applying manually.

---

## 6. Missing Regression Tests (Recommended Follow-Up)
Current unit suite covers 21 tests (all passing), including auth cache TTL capping, `Server-Timing` formatting, and 401 enforcement on all optimized endpoints. The following **integration/DB-backed tests** are not yet automated locally because no live test Postgres instance is configured:
1. **Concurrent bidding race test:** Two simultaneous `osl_record_bid` calls on the same lot (confirm sequential ordering and rejection of stale/under-increment bids).
2. **Double-click settlement test:** Two simultaneous `POST /api/lots/:id/sold` calls (confirm idempotent `already_settled` with single ledger debit).
3. **Undo-under-sequence test:** Bid #1 → Bid #2 → Undo → verify Bid #1 restored; Undo again → verify `leading_team_id = NULL` and `current_bid = base_price`.
4. **Reducer state transition unit tests:** Direct unit tests for `APPLY_BID_RECORDED`, `APPLY_BID_UNDONE`, `APPLY_LOT_SOLD`, and `APPLY_LOT_UNSOLD`.
5. **Cross-user auth cache test:** Verify two distinct tokens with different roles never collide in `authVerificationCache` or `authClientCache`.

---

## 7. Final Git Diff Assessment
- **Modified (17 files):** Backend auth/db/router/lot/player routes, `types.ts`, `auctionService.ts`, `teamService.ts`, `AuctionContext.tsx`, `LiveAuctionRoom.tsx`, rebuilt `api/index.mjs`, and docs.
- **Added (7 files):** `timing.ts`, `bootstrapRoutes.ts`, `perfMonitor.ts`, `022_performance_indexes.sql`, `performanceOptimizations.test.ts`, `performance-audit.md`, `performance-optimization-results.md`.
- **Cleanliness:** No credentials, secrets, dead debug logs, or unrelated refactors. Note: `api/index.mjs` diff is expected because it is the compiled esbuild bundle of the backend.

---

## 8. Post-Fix Verification & Next Steps
- **Tests:** 21 / 21 passed (re-run after `F-01` fix).
- **Build:** `npm run build` (`tsc && vite build && node scripts/build-api.mjs`) — **passed** (verified after `F-01` fix).
- **Next steps after commit/deploy:**
  1. Deploy to Vercel preview/production.
  2. Measure 10 warm trials per critical action via Chrome DevTools Network + `Server-Timing` headers.
  3. Confirm Vercel Function Region matches Supabase DB Region (`PERF-09`).
  4. Apply `022_performance_indexes.sql` manually after `EXPLAIN ANALYZE` (`PERF-10`).
