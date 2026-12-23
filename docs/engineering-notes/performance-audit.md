# OSL Auctioneer — Performance Audit, Root Cause Analysis & Optimization Blueprint

**Phase:** Phase 1 (Audit, Design & Task Breakdown — no source code or schema modified)
**Date:** 2026-12-23
**Production URL:** `https://osl-auctioneer.vercel.app/`
**Target:** Every critical auctioneer user action completes in **< 1,000 ms end-to-end** (user click → confirmed UI update).

---

## 1. Executive Summary

The OSL Auctioneer suffers from severe live-auction latency (observed **1.65s–4.14s** per action). Code-level tracing confirms that the primary cause is **architectural request amplification and sequential network waterfalls**, not heavy client rendering or large payloads:

1. **Full 9-request reload after almost every mutation:** `AuctionContext.loadDatabaseData()` executes `GET /api/sessions/active` followed sequentially by **8 parallel API calls** (`balances`, `squads`, `lots/active`, `players`, `players?scope=staging`, `lots/history`, `pool-configurations`, `setup/settings`). Nearly every mutation (`drawNextPlayer`, `markLotSold`, `markLotUnsold`, `createPlayer`, `updatePlayer`, `deletePlayer`, etc.) discards or ignores its authoritative mutation response and triggers this full 9-request reload (**10 HTTP requests per action**).
2. **Double sequential auth verification on every admin endpoint:** `verifyUserAuth()` (`src/server/auth.ts`) performs two remote sequential round-trips (`serverSupabase.auth.getUser(token)` + `client.rpc('is_auction_admin')`), creates a brand-new `createClient()` instance per request (`src/server/db.ts`), and then PostgreSQL RPCs call `is_auction_admin()` **a third time** internally.
3. **Redundant pre-flight DB reads in route handlers:** `handleDrawNextPlayer` makes **7 sequential Supabase round-trips** before returning (and the client then throws the returned lot away!). `handleMarkLotSold` and `handleMarkLotUnsold` execute pre-flight `auction_lots` reads duplicating checks already enforced inside the RPCs.
4. **Two-round-trip bidding and undo:** `recordBid` and `undoLastBid` await the mutation RPC and then sequentially call `GET /api/lots/active` (`refreshActiveLot()`), doubling latency on the highest-frequency live-auction action.
5. **Unfiltered `players` table scan & triple `pool_configurations` fetch:** `handleGetPlayers` executes `SELECT * FROM public.players` with no `session_id` filter and runs 3 sequential query phases (`pool_configurations` → `players` → parallel `auction_lots` + `team_squad_members`). Every `loadDatabaseData()` fetches `pool_configurations` **3 separate times**.
6. **Vercel serverless fan-out:** Firing 8 concurrent `/api/*` requests amplifies serverless contention and cold-start tail latency.
7. **Unnecessary `/login` hydration:** `AuctionProvider` wraps the entire router in `src/App.tsx`, firing 9 API requests immediately on mount even for unauthenticated visitors on `/login`.

With targeted mutation responses, removal of redundant pre-flight queries, in-process JWT/role verification caching, SQL query filtering, and eliminating full reloads on live auction actions, **all critical actions are projected to drop from 1.65–4.14s to ~250–650ms** (well under the 1,000ms SLA) without relaxing any transactional lock, RLS policy, or purse/reserve guarantee.

---

## 2. Current Architecture

### Frontend
- **Entry & Routing (`src/App.tsx`):** `AuthProvider` → `ToastProvider` → `AuctionProvider` → `BrowserRouter` (`/login`, `/`, `/live`, `/history`, `/setup`, `/teams`).
- **Global State (`src/context/AuctionContext.tsx`):** Single monolithic context holding `useReducer` state plus 8 `useState` values (`isLoading`, `error`, `activeSession`, `setupInitialPurse`, `setupSquadComposition`, `poolAUnsoldQueue`, `poolBUnsoldQueue`, `stagingPlayers`). No memoization of context `value`.
- **Services (`src/lib/auctionService.ts`, `src/lib/teamService.ts`, `src/lib/storageService.ts`):** Thin `fetch` wrappers calling `await authService.getSession()` before almost every request (even public `GET` routes).
- **Realtime / Polling:** **None.** All state synchronization is pull-based via `AuctionContext.loadDatabaseData()`.

### Backend
- **Runtime:** Single Node.js HTTP router (`src/server/router.ts`), bundled by `scripts/build-api.mjs` into `api/index.mjs` as a single catch-all Vercel serverless function (`src/server/vercelHandler.ts`).
- **Routing rewrite (`vercel.json`):** `/api/(.*)` → `/api/index.mjs?__path=$1` with `Cache-Control: no-store, max-age=0`.
- **Database Clients (`src/server/db.ts`):**
  - `serverSupabase` (cached singleton using `SUPABASE_SERVICE_ROLE_KEY || ANON_KEY`).
  - `getAuthenticatedServerSupabase(token)` (**creates a new `SupabaseClient` on every request**).
- **Auth Middleware (`src/server/auth.ts`):** `verifyUserAuth()` validates Bearer token via remote `auth.getUser(token)`, then executes `client.rpc('is_auction_admin')` (and for non-admins, `client.rpc('get_my_captain_profile')`).

### Database
- **Platform:** Supabase PostgreSQL 15+ (`database/osl_schema.sql` + migrations `001`–`021`).
- **Core Tables:** `teams`, `session_teams`, `auction_sessions`, `pool_configurations`, `players`, `staging_players`, `auction_lots`, `team_squad_members`, `bids`, `purse_ledger`, `audit_events`, `app_admin_users`, `app_captain_users`, `auction_setup_settings`.
- **Key View:** `team_purse_balances` (`security_invoker = true`, joins `session_teams`, `teams`, `auction_sessions` with grouped aggregations over `purse_ledger` and `team_squad_members`).
- **Transactional RPCs:** `SECURITY DEFINER`, `SET search_path = public, auth, pg_temp`, each calling `is_auction_admin()` internally and locking rows with `FOR UPDATE`: `osl_draw_next_player`, `osl_record_bid`, `osl_undo_last_bid`, `osl_mark_lot_sold`, `osl_mark_lot_unsold`.
- **RLS:** Public `SELECT` (`USING (true)`) on core auction read tables; authenticated `SELECT` on `staging_players`; writes strictly via `SECURITY DEFINER` admin RPCs or admin-only policies.

---

## 3. Initial Performance Observations (Browser DevTools)

| Operation / Request | Observed Duration | Classification |
|---|---:|---|
| Drawing a player | 4.14 s | Critical (4.1× over target) |
| Recording a bid | 2.19–2.82 s | Critical (2.2–2.8× over target) |
| Marking a player sold | 1.65 s | Critical (1.7× over target) |
| Fetching players | 1.42–2.65 s | High |
| Fetching auction history | ~1.00 s | High |
| Fetching pool configurations | ~1.00 s | High |
| Fetching auction settings | ~1.00 s | High |
| Fetching squads | ~0.60–1.60 s | High |
| Fetching balances | ~0.60 s | Moderate–High |

> **Important:** These are browser-observed durations combining network transit (client → Vercel → Supabase), Vercel serverless startup/execution, auth checks, PostgreSQL query execution, and browser scheduling. Backend vs. DB execution time must be isolated with instrumentation in Phase 2.

---

## 4. Critical Operation Execution Flows

### 4.1 Draw a Player (`LiveAuctionRoom.tsx` → `POST /api/lots/draw`)

```mermaid
sequenceDiagram
  autonumber
  participant UI as LiveAuctionRoom / AuctionContext
  participant API as Vercel /api/index.mjs
  participant Auth as Supabase Auth API
  participant DB as Supabase PostgREST / PG

  UI->>API: POST /api/lots/draw
  API->>Auth: auth.getUser(token)
  API->>DB: rpc('is_auction_admin')
  API->>DB: SELECT auction_sessions (status, stage)
  Note over API,DB: Optional: rpc('osl_start_session') if draft/setup
  API->>DB: SELECT auction_lots (outcome='active')
  API->>DB: rpc('osl_draw_next_player') [calls is_auction_admin again]
  API->>DB: SELECT auction_lots + players + teams
  API-->>UI: 201 { lot }
  Note over UI: Discards returned lot! Calls loadDatabaseData(true)
  UI->>API: GET /api/sessions/active
  API->>DB: 1-3 sequential SELECT auction_sessions queries
  API-->>UI: 200 { session }
  par 8 Parallel Requests
    UI->>API: GET /api/teams/balances
    UI->>API: GET /api/teams/squads
    UI->>API: GET /api/lots/active
    UI->>API: GET /api/players (3 sequential DB phases, full table scan)
    UI->>API: GET /api/players?scope=staging (2 sequential DB phases)
    UI->>API: GET /api/lots/history
    UI->>API: GET /api/pool-configurations
    UI->>API: GET /api/setup/settings
  end
  UI-->>UI: Full context re-render
```

**Totals:** **10 HTTP requests**, **18+ remote Supabase calls**, **4+ sequential waterfalls**.

### 4.2 Record a Bid (`LiveAuctionRoom.tsx` → `POST /api/lots/:id/bid`)

```mermaid
sequenceDiagram
  autonumber
  participant UI as LiveAuctionRoom / AuctionContext
  participant API as Vercel /api/index.mjs
  participant Auth as Supabase Auth API
  participant DB as Supabase PostgREST / PG

  UI->>UI: Client validation + SELECT_BIDDING_TEAM dispatch
  UI->>API: POST /api/lots/:id/bid
  API->>Auth: auth.getUser(token)
  API->>DB: rpc('is_auction_admin')
  API->>DB: rpc('osl_record_bid') [checks admin, locks lot/session/team, checks purse & reserve, inserts bid, updates lot]
  API-->>UI: 200 { bid_id, bid_sequence, amount, leading_team }
  UI->>API: GET /api/lots/active?sessionId=... (refreshActiveLot)
  API->>DB: SELECT auction_lots + player + leading_team + bids
  API-->>UI: 200 { lot }
  UI-->>UI: SET_ACTIVE_LOT dispatch
```

**Totals:** **2 sequential HTTP requests**, **4 sequential remote Supabase calls** (plus `authService.getSession()` twice).

### 4.3 Mark a Player Sold (`LiveAuctionRoom.tsx` → `POST /api/lots/:id/sold`)

```mermaid
sequenceDiagram
  autonumber
  participant UI as LiveAuctionRoom / AuctionContext
  participant API as Vercel /api/index.mjs
  participant Auth as Supabase Auth API
  participant DB as Supabase PostgREST / PG

  UI->>API: POST /api/lots/:id/sold
  API->>Auth: auth.getUser(token)
  API->>DB: rpc('is_auction_admin')
  API->>DB: SELECT auction_lots (redundant pre-flight check)
  API->>DB: rpc('osl_mark_lot_sold') [checks admin, locks lot/session/team, validates bid, inserts squad & ledger, clears active_lot_id, logs audit]
  API-->>UI: 200 { lot_id, winning_team, final_price }
  UI->>UI: dispatch SET_ACTIVE_LOT(null)
  UI->>API: GET /api/sessions/active
  par 8 Parallel Requests (loadDatabaseData)
    UI->>API: balances, squads, lots/active, players, staging, history, pool-configs, setup/settings
  end
```

**Totals:** **10 HTTP requests**, **15+ remote Supabase calls**.

### 4.4 Mark a Player Unsold (`LiveAuctionRoom.tsx` → `POST /api/lots/:id/unsold`)
Identical pattern to Mark Sold: `verifyUserAuth` (2 calls) → redundant `SELECT auction_lots` (1 call) → `osl_mark_lot_unsold` (1 call) → `loadDatabaseData(true)` (**9 more HTTP requests**). **Total: 10 HTTP requests.**

### 4.5 Undo Last Bid (`LiveAuctionRoom.tsx` → `POST /api/lots/:id/undo-bid`)
Identical pattern to Record Bid: `verifyUserAuth` (2 calls) → `osl_undo_last_bid` (1 call) → `refreshActiveLot()` (`GET /api/lots/active`, 1 call). **Total: 2 sequential HTTP requests, 4 remote Supabase calls.**

### 4.6 Add / Edit Player (`AuctionSetup.tsx` → `POST /api/players` / `PATCH /api/players/:id`)
1. Optional photo upload to Supabase Storage (`uploadPlayerPhoto`).
2. `POST /api/players` or `PATCH /api/players/:id`:
   - `verifyUserAuth` (2 sequential calls).
   - `findStagingNameConflict()` (`src/server/routes/playerRoutes.ts:7-59`): 3 parallel full-ish reads (`staging_players`, `teams`, `players WHERE is_retained=true LIMIT 50`).
   - `INSERT`/`UPDATE` `staging_players` returning row.
3. Frontend calls `loadDatabaseData(true)` (**+9 HTTP requests** — even though only `stagingPlayers` changed!).
**Total: 10 HTTP requests** (11 with photo upload).

---

## 5. Request-by-Request Analysis (`loadDatabaseData`)

| Request | Triggered By | Actually Changes On Draw? | Actually Changes On Sold? | Actually Changes On Unsold? | Actually Changes On Add/Edit Player? |
|---|---|---|---|---|---|
| `GET /api/sessions/active` | `loadDatabaseData` | Only if auto-started from draft | No (`active_lot_id` cleared) | No (`active_lot_id` cleared) | No |
| `GET /api/teams/balances` | `loadDatabaseData` | No | Yes (winning team only) | No | No |
| `GET /api/teams/squads` | `loadDatabaseData` | No | Yes (1 row added) | No | No |
| `GET /api/lots/active` | `loadDatabaseData` | Yes (already returned by draw!) | No (now `null`) | No (now `null`) | No |
| `GET /api/players?sessionId=...` | `loadDatabaseData` | No (drawn lot is active, not sold) | Yes (1 player status → sold) | Yes (1 player status → unsold) | No |
| `GET /api/players?scope=staging` | `loadDatabaseData` | **No** | **No** | **No** | Yes (1 row) |
| `GET /api/lots/history` | `loadDatabaseData` | **No** | Yes (1 entry added) | Yes (1 entry + queue) | **No** |
| `GET /api/pool-configurations` | `loadDatabaseData` | **No** | **No** | **No** | **No** |
| `GET /api/setup/settings` | `loadDatabaseData` | **No** | **No** | **No** | **No** |

**Key takeaway:** On `drawNextPlayer`, **0** of the 9 follow-up requests are needed. On `markLotSold`, only balances/squad/history/1-player-status change (staging, pool configs, settings, active session, active lot do not need re-fetching). On `markLotUnsold`, only history/unsold-queue/1-player-status change.

---

## 6. Frontend Findings

- **`AuctionContext.tsx:230-370` (P0):** `loadDatabaseData()` performs 1 + 8 requests and is invoked unconditionally after almost every mutation.
- **`AuctionContext.tsx:381-417` (P0):** `drawNextPlayer` discards the lot returned by `POST /api/lots/draw`. `markLotSold` and `markLotUnsold` trigger full reloads instead of targeted state patches.
- **`AuctionContext.tsx:419-435` (P0):** `recordBid` and `undoLastBid` trigger a second HTTP round-trip via `refreshActiveLot()`.
- **`AuctionContext.tsx:684-730` (P2):** Single monolithic context value recreated on every render; `allSquadMembersForTeam` (`line 655`) is not memoized with `useCallback`.
- **`LiveAuctionRoom.tsx:71-73` & `759-844` (P2):** `recentlyAuctioned` sorts a copy of `state.history` on every render; team cards recompute `computeTeamSquadCounts`, `calculateReserveBreakdown`, and two `evaluateBidEligibility` calls for every team on every render (even when only `bidInputValue` changes).
- **`AuctionSetup.tsx:122-163` (P2):** Additional mount fetches (`GET /api/teams?includeInactive=true`, `GET /api/admin/captains`); `loadInactiveTeams` re-runs whenever `state.teams.length` changes.
- **`App.tsx:29` (P2):** `AuctionProvider` mounts even on `/login`, firing 9 unauthenticated requests on initial login page load.
- **`auctionService.ts` / `teamService.ts` (P3):** Public `GET` endpoints call `await authService.getSession()` and attach `Authorization` headers that the backend handlers ignore.

---

## 7. Backend Findings

- **`src/server/auth.ts:21-124` (P0):** Every authenticated request executes 2 sequential remote calls (`auth.getUser(token)` + `client.rpc('is_auction_admin')`), with no short-TTL cache or local JWT validation.
- **`src/server/db.ts:61-78` (P1):** `getAuthenticatedServerSupabase(token)` instantiates a brand-new `SupabaseClient` per request instead of reusing/caching client or passing headers on a lightweight helper.
- **`src/server/routes/lotRoutes.ts:85-239` (P0):** `handleDrawNextPlayer` makes 7 sequential Supabase calls (auth × 2, session read, optional start RPC, active-lot read, draw RPC, lot hydration read).
- **`src/server/routes/lotRoutes.ts:531-592` & `649-687` (P1):** `handleMarkLotSold` and `handleMarkLotUnsold` execute redundant pre-flight `auction_lots` `SELECT` queries before calling RPCs that immediately lock and re-validate the exact same row.
- **`src/server/routes/lotRoutes.ts:760-780` & `825-843` (P0):** `handleRecordBid` and `handleUndoLastBid` return minimal JSON rather than the updated active lot / bids snapshot, forcing the client into a second sequential HTTP request.
- **`src/server/routes/playerRoutes.ts:122-240` (P1):**
  - Sequential 3-phase execution (`pool_configurations` → `players` → parallel `auction_lots` + `team_squad_members`).
  - `SELECT * FROM players` has **no `session_id` filter**, transferring every historical session's players into Node.js memory to filter in JS.
  - `pool_configurations` queried on both normal and `scope=staging` calls (3× total per `loadDatabaseData()`).
- **`src/server/routes/sessionRoutes.ts:43-116` (P2):** `handleGetActiveSession` executes up to 3 sequential queries (`live/paused` → `draft/setup` → latest fallback).
- **`src/server/routes/teamRoutes.ts:105-162` (P2):** `handleGetSquadMembers` fetches deeply nested `lot -> bids -> team` for every squad member in one payload (large JSON as auction progresses).

---

## 8. Database Findings

### Confirmed Schema & RPC Observations
- **Existing Indexes (Good):** `idx_players_session_id` (`009`), `idx_one_active_lot_per_session`, `idx_one_active_player_draw`, `idx_unique_sold_player_per_session`, `idx_auction_lots_unsold_fifo`, `idx_bids_lot_chronological (lot_id, bid_sequence)`, `idx_squad_members_session`, `idx_squad_members_team`, `idx_purse_ledger_session`, `idx_purse_ledger_team`, `idx_session_teams_session_id`, `idx_session_teams_team_id`.
- **Missing / Potential Composite Indexes (Suspected — confirm via `EXPLAIN ANALYZE`):**
  - `auction_lots (session_id, outcome, settled_at DESC, lot_number DESC)` for `GET /api/lots/history`.
  - `team_squad_members (session_id, team_id)` covering `(acquisition_type, player_id)` for fast squad-count aggregation inside `osl_record_bid` / `osl_mark_lot_sold`.
  - `purse_ledger (session_id, team_id)` for `team_purse_balances` grouping (currently separate single-column indexes).
- **`team_purse_balances` view (`019`):** Aggregates **all sessions** across `purse_ledger` and `team_squad_members` in CTEs unless PostgreSQL pushes the `WHERE session_id = ...` filter down through the `GROUP BY` (typically does for equality on grouping key, but must be verified with `EXPLAIN ANALYZE`).
- **Triple `is_auction_admin()` check:** Called once by Node (`src/server/auth.ts`), once by PostgREST RLS/RPC context inside every mutation RPC (`osl_draw_next_player`, `osl_record_bid`, `osl_mark_lot_sold`, `osl_mark_lot_unsold`, `osl_undo_last_bid`).
- **Locking (Keep intact):** `osl_record_bid` and `osl_mark_lot_sold` acquire `FOR UPDATE` locks on `auction_lots`, `auction_sessions`, and `teams`. Under single-auctioneer live bidding this is minimal contention, but verify lock wait times under concurrent requests.
- **Unfiltered `players` query:** `handleGetPlayers` does not use `idx_players_session_id` at all because it omits `.eq('session_id', sessionId)`!

---

## 9. Network & Deployment Findings

- **Single Catch-All Serverless Function (`api/index.mjs`):** All `/api/*` routes route through one Vercel serverless function (`vercel.json`). Firing 8 concurrent requests from `loadDatabaseData()` can spin up multiple cold instances or queue on connections.
- **`Cache-Control: no-store, max-age=0`:** Correct for live mutations and active state; prevents stale data.
- **Cross-region latency risk (Suspected):** Vercel default function region vs. Supabase project region must be verified in production dashboards. If Vercel runs in `iad1` (US-East) and Supabase runs in `ap-south-1` (Mumbai) or vice versa, every single sequential round-trip pays **~150–250ms** of pure network RTT! With 4–7 sequential round-trips, that alone accounts for **600ms–1,750ms+**.
- **Image Assets:** Team logos and player photos load directly from Supabase Storage public URLs (`player-photos` bucket) via `getPublicUrl()`, not proxied through `/api/*`.

---

## 10. Confirmed Bottlenecks vs. 11. Suspected Bottlenecks

### Confirmed Bottlenecks (Code-Verified)
| ID | Severity | Area | Finding | Evidence |
|---|---|---|---|---|
| **B-01** | P0 | Frontend Sync | `drawNextPlayer`, `markLotSold`, `markLotUnsold` trigger full 9-request `loadDatabaseData(true)` (10 total requests) | `src/context/AuctionContext.tsx:381-417` |
| **B-02** | P0 | Backend Auth | Every admin request runs 2 sequential remote auth round-trips (`auth.getUser` + `rpc('is_auction_admin')`), plus RPC checks admin a 3rd time | `src/server/auth.ts:46,61` |
| **B-03** | P0 | Backend Draw | `handleDrawNextPlayer` makes 7 sequential Supabase calls (redundant session & active-lot reads + separate hydration query) | `src/server/routes/lotRoutes.ts:85-213` |
| **B-04** | P0 | Bid / Undo Flow | `recordBid` and `undoLastBid` require 2 sequential HTTP round-trips (mutation → `GET /api/lots/active`) | `src/context/AuctionContext.tsx:419-435`, `lotRoutes.ts:760-843` |
| **B-05** | P1 | Players API | `handleGetPlayers` runs 3 sequential DB phases and scans **all** `players` rows with no `session_id` filter; `pool_configurations` fetched 3× per refresh | `src/server/routes/playerRoutes.ts:122-240` |
| **B-06** | P1 | Settlement API | Redundant pre-flight `auction_lots` `SELECT` in `handleMarkLotSold` and `handleMarkLotUnsold` | `src/server/routes/lotRoutes.ts:531,649` |
| **B-07** | P1 | DB Client | `getAuthenticatedServerSupabase` calls `createClient()` on every request | `src/server/db.ts:61-78` |
| **B-08** | P2 | Auth / Mount | `AuctionProvider` wraps `/login`, triggering 9 API calls before login | `src/App.tsx:29` |
| **B-09** | P2 | UI Compute | Unmemoized `AuctionContext` value, `recentlyAuctioned` sort, and per-team reserve/eligibility calculations in `LiveAuctionRoom` | `AuctionContext.tsx:684`, `LiveAuctionRoom.tsx:71,759` |
| **B-10** | P2 | Payload / Squads | `handleGetSquadMembers` returns full nested bid histories for every squad member on every refresh | `src/server/routes/teamRoutes.ts:105-156` |

### Suspected Bottlenecks (Require Runtime Evidence)
| ID | Area | Hypothesis | Evidence Needed |
|---|---|---|---|
| **S-01** | Deployment Region | Vercel function region mismatch with Supabase DB region adding 150–250ms per sequential DB RTT | Vercel Project Settings (Function Region) + Supabase Project Settings (Region) + `Server-Timing` header |
| **S-02** | Serverless Cold Start | Vercel Node.js cold starts on `api/index.mjs` inflating first/parallel burst latency | Vercel Function Logs (init duration vs. execution duration) |
| **S-03** | DB Query Plans | `team_purse_balances` view aggregation / `osl_draw_next_player` `ORDER BY random()` / `lots/history` sort latency | Non-destructive `EXPLAIN ANALYZE` in Supabase SQL Editor |
| **S-04** | Connection Pooling | PostgREST / Supavisor latency under 8-request concurrent bursts | Supabase Query/API Logs + `Server-Timing` comparison |

---

## 12. Areas Requiring Instrumentation (Phase 2 Task `PERF-01`)

Add **non-intrusive** timing headers and logs before/during optimization:
- **`Server-Timing` HTTP response header** from `src/server/router.ts`: `auth;dur=X, db;dur=Y, total;dur=Z`.
- **Structured console timing** (JSON line per `/api/*` request with route, method, status, `authMs`, `dbMs`, `totalMs`, `bytes`).
- **Browser Performance API** (`performance.mark` / `performance.measure`) around `drawNextPlayer`, `recordBid`, `undoLastBid`, `markLotSold`, `markLotUnsold` in dev/staging or behind a debug flag.
- **Database:** Read-only `EXPLAIN (ANALYZE, BUFFERS)` on `team_purse_balances`, `players` session query, `auction_lots` history query, and `team_squad_members` query in Supabase SQL Editor.

---

## 13. Proposed Optimizations

Each proposal maps directly to confirmed bottlenecks while preserving all existing ACID, locking, RLS, and purse/reserve rules:

1. **OPT-01 (Addresses B-01, B-03) — Consolidated Authoritative Draw Response & Direct Hydration**
   - *Files:* `src/server/routes/lotRoutes.ts`, `src/context/AuctionContext.tsx`, optional SQL enhancement to `osl_draw_next_player`.
   - *Change:* Remove redundant pre-flight `auction_sessions` and `auction_lots` reads in `handleDrawNextPlayer` (handle RPC error codes cleanly; keep draft auto-start fallback only on explicit draft status error). In `AuctionContext.drawNextPlayer()`, directly `dispatch({ type: 'SET_ACTIVE_LOT', payload: lot })` instead of calling `loadDatabaseData(true)`.
   - *Impact:* **10 requests → 1 request**; **7 DB round-trips → 2 (or 1)**. Projected: **4.14s → ~350–550ms**.
   - *Risk:* Low–Medium. Ensure `active_stage` and `status` stay synced if auto-started from draft.

2. **OPT-02 (Addresses B-04) — Authoritative Bid & Undo Responses (Eliminate `refreshActiveLot`)**
   - *Files:* `src/server/routes/lotRoutes.ts`, `src/context/AuctionContext.tsx`.
   - *Change:* Return updated `currentBid`, `leadingTeamId`, `leadingTeamName`, and the newly created/undone bid entry directly from `POST /api/lots/:id/bid` and `POST /api/lots/:id/undo-bid` (constructed from the RPC result + request params, or 1 lightweight query for `undo-bid`'s restored team name). Update `AuctionContext` state directly (`SET_ACTIVE_LOT` patch) instead of calling `refreshActiveLot()`.
   - *Impact:* **2 sequential HTTP requests → 1 request**. Projected: **2.19–2.82s → ~250–450ms**.
   - *Risk:* Low. Must keep bid history order identical and handle undo-to-no-bids cleanly.

3. **OPT-03 (Addresses B-01, B-06) — Targeted State Updates on Sold & Unsold**
   - *Files:* `src/server/routes/lotRoutes.ts`, `src/context/AuctionContext.tsx`.
   - *Change:* Remove redundant pre-flight `auction_lots` `SELECT` in `handleMarkLotSold` and `handleMarkLotUnsold` (RPCs already validate under `FOR UPDATE` locks and return `already_settled` / `already_unsold`). Return compact authoritative delta (updated team balance row, updated player status, new history entry, and for unsold the updated unsold queue item). Update `AuctionContext` locally from the confirmed response instead of calling `loadDatabaseData(true)`.
   - *Impact:* **10 requests → 1 request** (or 1 + 1 targeted fetch if delta is kept minimal). Projected: **1.65s → ~300–550ms**.
   - *Risk:* Medium. Must verify purse balance, reserve, squad count, `history`, `players`, and `unsoldQueue` match DB 100%.

4. **OPT-04 (Addresses B-02) — Short-TTL Verified Auth Cache (Server-Side)**
   - *Files:* `src/server/auth.ts`.
   - *Change:* Cache verified `(userId, isAdmin, isCaptain, captainTeamId)` keyed by SHA-256 hash of token for a short TTL (e.g., **15–30 seconds**, capped by token `exp`) in module memory on warm serverless instances. Note: PostgreSQL RPCs still independently verify `auth.uid()` and `is_auction_admin()` inside the database, so **security is strictly defense-in-depth with zero weakening**.
   - *Impact:* Eliminates **2 remote round-trips** per warm admin request (**~300–600ms saved on every single bid/draw/sold/unsold/player action**).
   - *Risk:* Low. Token revocation/role demotion still blocked immediately by PG RPC `is_auction_admin()` and expires within 15–30s from cache.

5. **OPT-05 (Addresses B-05) — Filter `players` by `session_id` & Parallelize Queries**
   - *Files:* `src/server/routes/playerRoutes.ts`.
   - *Change:* Push `session_id` filter to PostgreSQL (`or('session_id.eq.<id>')` or filtered query + fallback for cross-session squad/lot refs) and run `pool_configurations`, `players`, `auction_lots`, and `team_squad_members` in parallel via `Promise.all` instead of 3 sequential phases.
   - *Impact:* Cuts `GET /api/players` from **1.42–2.65s** down to **~200–500ms**.
   - *Risk:* Low. Verify session-isolated players match existing `sessionScopedPlayers` filter identically.

6. **OPT-06 (Addresses B-01 on Setup) — Targeted Sync for Add / Edit / Delete Player**
   - *Files:* `src/context/AuctionContext.tsx`.
   - *Change:* On `createPlayer`, `updatePlayer`, `deletePlayer`, update `stagingPlayers` directly from the authoritative API response instead of calling `loadDatabaseData(true)`.
   - *Impact:* **10 requests → 1 request** for roster management.
   - *Risk:* Low.

7. **OPT-07 (Addresses B-01 on Bootstrap) — Consolidated `/api/bootstrap` Endpoint**
   - *Files:* `src/server/router.ts`, new `handleGetBootstrap` handler, `src/context/AuctionContext.tsx`.
   - *Change:* Add a single `GET /api/bootstrap?sessionId=...` endpoint that resolves the active session once and queries balances, squads, active lot, players, staging players, history, pool configs (once instead of 3×!), and setup settings in a single parallel batch inside one Vercel invocation.
   - *Impact:* **9 HTTP requests → 1 HTTP request** on initial load / manual refresh. Dramatically cuts Vercel serverless fan-out and cold-start contention.
   - *Risk:* Low. Keep existing individual endpoints for backward compatibility and targeted refreshes.

8. **OPT-08 (Addresses S-03) — Composite Database Indexes Migration (`022_performance_indexes.sql`)**
   - *Files:* New migration (Phase 2 only, manual apply after `EXPLAIN ANALYZE`).
   - *Change:* Add targeted composite indexes if confirmed beneficial by `EXPLAIN ANALYZE`: `auction_lots (session_id, outcome, settled_at DESC, lot_number DESC)`, `team_squad_members (session_id, team_id)`, `purse_ledger (session_id, team_id)`.
   - *Impact:* Faster history, squad-count, and balance queries under larger rosters/multi-session histories.
   - *Risk:* Low (non-destructive `CREATE INDEX IF NOT EXISTS`).

9. **OPT-09 (Addresses B-08) — Gate `AuctionProvider` Fetch on Authentication**
   - *Files:* `src/App.tsx` / `src/context/AuctionContext.tsx`.
   - *Change:* Defer initial hydration until user is authenticated (skip automatic fetch on `/login`).
   - *Impact:* Eliminates 9 wasted requests on unauthenticated page loads.
   - *Risk:* Low.

10. **OPT-10 (Addresses B-09) — Memoize `AuctionContext` & `LiveAuctionRoom` Computations**
    - *Files:* `src/context/AuctionContext.tsx`, `src/screens/LiveAuctionRoom.tsx`.
    - *Change:* Wrap context value and `allSquadMembersForTeam` in `useMemo`/`useCallback`. Memoize `recentlyAuctioned` and pre-index squad counts per team via `Map<teamId, SquadCounts>` instead of scanning `state.squadPlayers` per card.
    - *Impact:* Lower React render time and zero wasted work on typing/selecting teams.
    - *Risk:* Low.

---

## 14. Prioritized Implementation Roadmap (Phase 2)

| Priority | Tasks | Focus |
|---|---|---|
| **P0 (Critical — Live Auction Path)** | `PERF-01` (Instrumentation), `PERF-02` (Auth cache), `PERF-03` (Bid/Undo 1-RT), `PERF-04` (Draw 1-RT, no full reload), `PERF-05` (Sold/Unsold targeted sync + remove pre-flight reads) | Immediately brings Draw, Bid, Undo, Sold, Unsold under 1,000 ms |
| **P1 (High — Common Operations & Fan-Out)** | `PERF-06` (`GET /api/players` SQL filter + parallel), `PERF-07` (Add/Edit/Delete player targeted sync), `PERF-08` (`GET /api/bootstrap` endpoint), `PERF-09` (Verify Vercel↔Supabase region co-location) | Cuts initial load from 9 requests → 1 and fixes player list latency |
| **P2 (Secondary Improvements)** | `PERF-10` (Composite DB indexes after `EXPLAIN ANALYZE`), `PERF-11` (Gate `AuctionProvider` on auth), `PERF-12` (Memoize `AuctionContext` & `LiveAuctionRoom`), `PERF-13` (Optimize `handleGetSquadMembers` & `handleGetActiveSession`) | Removes remaining wasted work and improves scaling |
| **P3 (Low-Impact / Polish)** | `PERF-14` (Remove unused `authService.getSession()` calls on public GETs) | Minor cleanup |

---

## 15. Risks & Regression Considerations

- **Stale balances / reserve mismatch:** Mitigated by keeping all solvency & reserve checks authoritative in PostgreSQL RPCs (`osl_record_bid`, `osl_mark_lot_sold`) and updating UI from the server-confirmed mutation response (never optimistic-only for financial state).
- **Double-click / concurrent actions:** Existing `isSubmittingBid`, `isUndoingBid`, `isDrawing`, `isSettling` UI guards + PostgreSQL `FOR UPDATE` row locks + partial unique indexes (`idx_one_active_lot_per_session`, `idx_unique_sold_player_per_session`) remain completely unchanged.
- **Auth cache invalidation:** Short TTL (15–30s) plus mandatory PG-side `is_auction_admin()` inside every write RPC prevents privilege escalation even if a user is revoked mid-session.
- **Draft → Live transition on first Draw:** When `drawNextPlayer` auto-starts a draft session, ensure response carries the updated `session` status/stage so `LiveAuctionRoom` exits standby state accurately.
- **Undo to empty bid history:** When `undoLastBid` reverses the opening bid, ensure `leadingTeamId: null`, `leadingTeamName: null`, and `currentBid: basePrice` are accurately updated in UI state.

---

## 16. Benchmarking Methodology

To compare Phase 1 baseline vs. Phase 2 optimized performance under equivalent conditions:

1. **Metrics per operation:** End-to-end wall-clock latency (ms), HTTP request count, cumulative request duration (ms), payload bytes, `Server-Timing` (`auth`, `db`, `total`), and React render count/duration.
2. **Protocol:** Run each critical operation (`draw`, `bid`, `undo`, `sold`, `unsold`, `add player`, `edit player`) **10 trials** (discarding trial #1 as cold start, recording cold start separately). Compute **median (p50)** and **p95**.
3. **Tools:**
   - Chrome DevTools Network (disable cache, no throttling first, then Fast 3G/4G profile optional).
   - `Server-Timing` header parsed in DevTools Timing tab.
   - `performance.mark()` / `performance.measure()` for user-click → paint latency.
   - Supabase SQL Editor read-only `EXPLAIN (ANALYZE, BUFFERS)` for DB queries (never run destructive writes or load tests on production).
4. **Environment parity:** Same browser, same region/network, same session size (team count + player count).

---

## 17. Phase 2 Acceptance Criteria

- Draw a player: **< 1,000 ms** p95 (target: 1 HTTP request, ≤ 2 DB RTTs).
- Record a bid: **< 1,000 ms** p95 (target: 1 HTTP request).
- Undo last bid: **< 1,000 ms** p95 (target: 1 HTTP request).
- Mark player sold: **< 1,000 ms** p95 (target: 1 HTTP request).
- Mark player unsold: **< 1,000 ms** p95 (target: 1 HTTP request).
- Add / edit / delete player: **< 1,000 ms** p95 (excluding optional image upload time, target: 1 API request).
- All existing unit tests pass (`tests/*.test.ts`), plus new regression tests covering targeted state updates, bid/undo response shape, and auth cache TTL behavior.
- Zero regression in purse calculation, Pool A/B reserve lifecycle, exact Pool A allocation, dynamic teams, captain read-only portal, or audit logging.
- `npm run build` (`tsc && vite build && node scripts/build-api.mjs`) passes cleanly.
