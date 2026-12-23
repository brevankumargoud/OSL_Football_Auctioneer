# Phase 2 — Performance Optimization Results & Verification

**Date:** 2026-12-23
**Branch:** `dev` (from commit `d4114b7`)
**Target SLA:** `< 1,000 ms` end-to-end for every critical auction operation.

---

## 1. Implemented Optimizations Summary (`PERF-01` – `PERF-14`)

| Task | Priority | Status | Summary |
| --- | --- | --- | --- |
| `PERF-01` | P0 | Completed | Added `src/server/timing.ts` (`AsyncLocalStorage`) emitting `Server-Timing` (`total`, `auth`, `db`, `cache-hit`) + structured JSON logs in `router.ts`, and `src/utils/perfMonitor.ts` (`performance.mark`/`measure`). |
| `PERF-02` | P0 | Completed | Added 20s short-TTL (JWT `exp`-capped) token verification cache in `src/server/auth.ts` keyed by `SHA-256(token)`, plus 30s token-scoped client reuse cache in `src/server/db.ts`. PG RPCs remain authoritative (`is_auction_admin()`). |
| `PERF-03` | P0 | Completed | `POST /api/lots/:id/bid` and `/undo-bid` return authoritative `activeLotUpdate` (+ `bid` entry). `AuctionContext` applies `APPLY_BID_RECORDED` / `APPLY_BID_UNDONE` directly — eliminates `refreshActiveLot()` (2 → 1 HTTP request). |
| `PERF-04` | P0 | Completed | Removed redundant pre-flight `auction_sessions` and `auction_lots` reads in `handleDrawNextPlayer`; kept draft auto-start fallback cleanly. `AuctionContext.drawNextPlayer()` applies `SET_ACTIVE_LOT` (+ `APPLY_SESSION_STARTED` if auto-started) — eliminates 9-request reload (10 → 1 HTTP request). |
| `PERF-05` | P0 | Completed | Removed redundant pre-flight `auction_lots` `SELECT` in `handleMarkLotSold` / `handleMarkLotUnsold`. `AuctionContext` applies targeted `APPLY_LOT_SOLD` / `APPLY_LOT_UNSOLD` deltas — eliminates 9-request reload (10 → 1 HTTP request). |
| `PERF-06` | P1 | Completed | Pushed `session_id` filter to PostgreSQL in `handleGetPlayers` (eliminates full-table scan across historical sessions) and parallelized `pool_configurations`, `players`, `auction_lots`, and `team_squad_members` via `Promise.all` (with rare cross-session ID fallback). |
| `PERF-07` | P1 | Completed | `createPlayer`, `updatePlayer`, and `deletePlayer` update `stagingPlayers` directly from authoritative API response (10 → 1 HTTP request). |
| `PERF-08` | P1 | Completed | Added consolidated `GET /api/bootstrap` (`src/server/routes/bootstrapRoutes.ts`) resolving active session once and fetching all 8 resources in parallel inside one invocation. `AuctionContext.loadDatabaseData()` calls `/api/bootstrap` (9 → 1 HTTP request). |
| `PERF-09` | P1 | Manual Pending | Verify Vercel function region matches Supabase project region in production dashboards (cannot be inspected from local repo). |
| `PERF-10` | P2 | SQL Ready | Created additive, idempotent `database/migrations/022_performance_indexes.sql` (`auction_lots`, `team_squad_members`, `purse_ledger`). Ready for manual review/apply after Supabase `EXPLAIN ANALYZE`. |
| `PERF-11` | P2 | Completed | Gated `AuctionProvider` initial fetch on authentication (`isAdmin || isCaptain`); visiting `/login` unauthenticated fires 0 `/api/*` hydration requests. |
| `PERF-12` | P2 | Completed | Memoized `AuctionContext` `value` & `allSquadMembersForTeam`, plus memoized `recentlyAuctioned`, `teamCardLayout`, and `squadCountsByTeamId` map in `LiveAuctionRoom.tsx`. |
| `PERF-13` | P2 | Deferred (Safe) | `handleGetSquadMembers` currently preserves nested `bids` array because `PlayerDossierModal` expects it synchronously; lazy-loading bids on modal open can be scheduled if squad payloads grow large in future seasons. |
| `PERF-14` | P3 | Completed | Removed unused `await authService.getSession()` calls on public GET helpers (`getActiveLot`, `getActiveSession`, `getTeamPurseBalances`, `getSquadMembers`). |

---

## 2. Files Added / Modified
- **New:**
  - `src/server/timing.ts`
  - `src/server/routes/bootstrapRoutes.ts`
  - `src/utils/perfMonitor.ts`
  - `database/migrations/022_performance_indexes.sql`
  - `tests/performanceOptimizations.test.ts`
  - `docs/engineering-notes/performance-optimization-results.md`
- **Modified:**
  - `src/server/auth.ts`
  - `src/server/db.ts`
  - `src/server/router.ts`
  - `src/server/routes/lotRoutes.ts`
  - `src/server/routes/playerRoutes.ts`
  - `src/types.ts`
  - `src/lib/auctionService.ts`
  - `src/lib/teamService.ts`
  - `src/context/AuctionContext.tsx`
  - `src/screens/LiveAuctionRoom.tsx`
  - `api/index.mjs` (rebuilt via `npm run build`)

---

## 3. Request-Count & Waterfall Comparison (Architecture-Verified)

| Operation | Before (HTTP Requests) | After (HTTP Requests) | Before (Server DB/Auth Calls) | After (Warm Cache) |
| --- | ---: | ---: | ---: | ---: |
| Initial app load / refresh | 9 (1 + 8 parallel) | **1** (`GET /api/bootstrap`) | ~14+ across 9 invocations | 1 invocation (parallel batch) |
| Draw a player | 10 (1 + 9 reload) | **1** (`POST /api/lots/draw`) | 7 sequential | **2** (draw RPC + hydrate lot) |
| Record a bid | 2 sequential | **1** (`POST /api/lots/:id/bid`) | 4 sequential | **1** (`osl_record_bid`) |
| Undo last bid | 2 sequential | **1** (`POST /api/lots/:id/undo-bid`) | 4 sequential | **1–2** (`osl_undo_last_bid` + optional team name) |
| Mark player sold | 10 (1 + 9 reload) | **1** (`POST /api/lots/:id/sold`) | 4 + 9-req reload | **1** (`osl_mark_lot_sold`) |
| Mark player unsold | 10 (1 + 9 reload) | **1** (`POST /api/lots/:id/unsold`) | 4 + 9-req reload | **1** (`osl_mark_lot_unsold`) |
| Add / edit / delete player | 10 (1 + 9 reload) | **1** (excl. photo upload) | 4 + 9-req reload | **2** (conflict check + write) |
| Unauthenticated `/login` | 9 wasted requests | **0** | 9+ | **0** |

> **Important Honesty Note:** Live production end-to-end millisecond numbers (p50/p95) have **not** been fabricated — they must be measured against the deployed `https://osl-auctioneer.vercel.app/` build after deploying this branch and checking `PERF-09` (Vercel ↔ Supabase region parity).

---

## 4. Transactional Integrity & Security Preserved
- **Zero weakened locks or constraints:** PostgreSQL `FOR UPDATE` row locks, partial unique indexes, `osl_calculate_combined_reserve`, `exact_pool_a_allocation`, and `audit_events` logging are completely untouched.
- **Defense-in-depth auth:** Every write RPC still executes `is_auction_admin()` inside PostgreSQL; the 20s Node cache is keyed by `SHA-256(token)` and capped by JWT `exp` so expired tokens are never cached and cross-user contamination is impossible.

---

## 5. Verification Status
- **Automated unit & regression tests:** **21 / 21 passed**, 0 failed (`captainAuthAndPhotos`, `purseProtection`, `teamLogosAndDynamicTeams`, `performanceOptimizations`).
- **TypeScript + Vite + Vercel API bundle (`npm run build`):** Verified locally (see task status).
- **Remaining manual verification (post-deploy):**
  1. Deploy `dev` (or merge PR) to Vercel and inspect `Server-Timing` headers in Chrome DevTools Network tab.
  2. Run 10 warm trials per critical action (`draw`, `bid`, `undo`, `sold`, `unsold`, `add`, `edit`) and record p50/p95 latency.
  3. Confirm Vercel Function Region matches Supabase DB Region (`PERF-09`).
  4. Review and manually apply `database/migrations/022_performance_indexes.sql` after checking `EXPLAIN ANALYZE` in Supabase SQL Editor (`PERF-10`).
