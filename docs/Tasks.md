# Tasks — Final Pre-Auction Upgrade

1. **Repository & baseline inspection** (AC: branch, dirty files, schema, routes, tests, and hardcoded 5-team assumptions identified).
2. **Documentation & design** (AC: `Requirements.md`, `Design.md`, `Tasks.md`, `Context.md`, `task_status.md`, `engineering-notes/feature-implementation-notes.md` created/updated).
3. **Database migration `019_team_logos_and_dynamic_teams.sql`** (AC: backward-compatible `logo_path`, `is_active`, `session_teams`, backfill, updated `team_purse_balances`, admin RPCs, session-participation checks in `osl_record_bid` & `osl_mark_lot_sold`).
4. **Backend API routes & types** (AC: `POST/DELETE /api/teams/:id/logo`, `POST /api/teams`, `DELETE /api/teams/:id`, `POST /api/teams/:id/restore`, `GET /api/teams` supporting `includeInactive`, `logo_path` exposed in balances/squads/history/active lot, auth enforced on all mutations).
5. **Frontend services & `TeamLogo` component** (AC: `teamService` methods & mappings separate logo from captain photo; `TeamLogo` uses `object-contain` and falls back to initials/emblem, never captain photo).
6. **Dynamic team management UI in `AuctionSetup.tsx`** (AC: add team, edit team, upload/replace/remove team logo, separate captain photo upload, remove team with confirmation & safety messaging, restore deactivated team, dynamic team count labels).
7. **Logo display & dynamic grids across screens** (AC: `TeamsSquads`, `AuctionDashboard`, `AuctionHistoryUnsold`, `CaptainLayout` use `TeamLogo` for teams and keep captain/player photos for individuals; no hardcoded 5-team grids/labels).
8. **Live Auctioneer Controls redesign** (AC: compact rectangular cards, exact 3/4/5/6-team arrangements with centered staggered rows, equal card widths, `object-contain` logos, selected & leading badges, `+₹500`/`+₹1,000` buttons inside cards with `stopPropagation()`, manual controls intact below).
9. **Automated tests & production build** (AC: tests for logos, dynamic team management, layout helper, auth, and purse calculations pass; `npm run build` succeeds including `api/index.mjs`).
10. **Verification & final report** (AC: browser/visual verification where available, documentation status finalized, manual verification checklist & commit message delivered without auto-committing).

---

# Tasks — Phase 2 Performance Optimization (Completed)

Detailed findings and diagrams: [performance-audit.md](engineering-notes/performance-audit.md).

## P0 — Critical Live Auction Path
1. **`PERF-01` Add lightweight timing instrumentation** (`src/server/router.ts`, optional client dev marks)
   - *Deps:* None.
   - *AC:* Responses emit `Server-Timing` (`auth`, `db`, `total`); structured JSON logs record route, status, duration, payload bytes; baseline benchmark captured.
   - *Verify:* Local/staging DevTools Timing tab + 10-run p50/p95 table recorded.
2. **`PERF-02` Add short-TTL auth verification cache** (`src/server/auth.ts`, `src/server/db.ts`)
   - *Deps:* `PERF-01`.
   - *AC:* Warm requests skip redundant `auth.getUser` + `rpc('is_auction_admin')` for 15–30s (capped by JWT `exp`); PG RPCs continue enforcing `is_auction_admin()`; unit test covers expiry and cache miss.
   - *Verify:* `Server-Timing: auth` drops to < 1ms on warm consecutive requests; unit tests pass.
3. **`PERF-03` Single-round-trip bid & undo mutations** (`src/server/routes/lotRoutes.ts`, `src/context/AuctionContext.tsx`)
   - *Deps:* `PERF-02`.
   - *AC:* `POST /api/lots/:id/bid` and `/undo-bid` return authoritative updated bid/lot state; `AuctionContext` patches state directly without calling `refreshActiveLot()`.
   - *Verify:* Network tab shows 1 HTTP request per bid/undo; undo-to-empty-bids resets cleanly; end-to-end < 1,000 ms.
4. **`PERF-04` Single-round-trip player draw** (`src/server/routes/lotRoutes.ts`, `src/context/AuctionContext.tsx`)
   - *Deps:* `PERF-02`.
   - *AC:* Remove redundant pre-flight `auction_sessions` and `auction_lots` reads in `handleDrawNextPlayer`; return hydrated lot (+ session if auto-started); `AuctionContext.drawNextPlayer()` updates state directly without `loadDatabaseData(true)`.
   - *Verify:* Network tab shows 1 HTTP request per draw; draft→live auto-start still works; end-to-end < 1,000 ms.
5. **`PERF-05` Targeted state sync on sold & unsold** (`src/server/routes/lotRoutes.ts`, `src/context/AuctionContext.tsx`)
   - *Deps:* `PERF-02`.
   - *AC:* Remove redundant pre-flight `auction_lots` `SELECT` in `handleMarkLotSold` / `handleMarkLotUnsold`; return compact authoritative delta (team balance, player status, history/unsold entry); `AuctionContext` applies delta without `loadDatabaseData(true)`.
   - *Verify:* Network tab shows 1 HTTP request per sold/unsold; purses, reserves, squad counts, history, and unsold FIFO queue match DB; end-to-end < 1,000 ms.

## P1 — Common Operations & Serverless Fan-Out
6. **`PERF-06` Filter & parallelize `GET /api/players`** (`src/server/routes/playerRoutes.ts`)
   - *Deps:* `PERF-01`.
   - *AC:* Add `session_id` filter in SQL (do not scan all sessions' players); run `pool_configurations`, `players`, `auction_lots`, and `team_squad_members` in parallel.
   - *Verify:* Identical output for active session; latency drops significantly in benchmark.
7. **`PERF-07` Targeted sync for player add / edit / delete** (`src/context/AuctionContext.tsx`)
   - *Deps:* None.
   - *AC:* `createPlayer`, `updatePlayer`, `deletePlayer` update `stagingPlayers` directly from API response without calling `loadDatabaseData(true)`.
   - *Verify:* Network tab shows 1 API request per mutation (plus optional photo upload).
8. **`PERF-08` Consolidated `GET /api/bootstrap` endpoint** (`src/server/router.ts`, `src/context/AuctionContext.tsx`)
   - *Deps:* `PERF-06`.
   - *AC:* Single endpoint resolves active session once and queries balances, squads, active lot, players, staging players, history, pool configs (once, not 3×), and setup settings in parallel.
   - *Verify:* Initial app load / manual refresh fires 1 HTTP request instead of 9.
9. **`PERF-09` Verify Vercel ↔ Supabase region co-location** (Deployment configuration)
   - *Deps:* `PERF-01`.
   - *AC:* Confirm function region matches Supabase DB region (or document recommended region change for operator approval).
   - *Verify:* Check Vercel & Supabase dashboards and compare RTT before/after.

## P2 — Secondary Improvements
10. **`PERF-10` Composite database indexes migration** (`database/migrations/022_performance_indexes.sql`)
    - *Deps:* Read-only `EXPLAIN ANALYZE` in Supabase SQL Editor.
    - *AC:* Add only indexes proven beneficial (`auction_lots`, `team_squad_members`, `purse_ledger`), using `CREATE INDEX IF NOT EXISTS`.
    - *Verify:* Re-run `EXPLAIN ANALYZE` after manual SQL execution.
11. **`PERF-11` Gate `AuctionProvider` hydration on authentication** (`src/App.tsx`, `src/context/AuctionContext.tsx`)
    - *Deps:* None.
    - *AC:* Visiting `/login` unauthenticated fires 0 `/api/*` hydration requests.
    - *Verify:* DevTools Network tab on `/login` shows no auction data fetches.
12. **`PERF-12` Memoize `AuctionContext` & `LiveAuctionRoom` computations** (`src/context/AuctionContext.tsx`, `src/screens/LiveAuctionRoom.tsx`)
    - *Deps:* None.
    - *AC:* Memoize context `value`, `allSquadMembersForTeam`, `recentlyAuctioned`, and pre-compute per-team squad counts map.
    - *Verify:* React DevTools Profiler confirms reduced unnecessary re-renders on input changes.
13. **`PERF-13` Optimize `handleGetSquadMembers` & `handleGetActiveSession`** (`src/server/routes/teamRoutes.ts`, `src/server/routes/sessionRoutes.ts`)
    - *Deps:* `PERF-01`.
    - *AC:* Consider omitting full nested `bids` array from squad list response (lazy-load on dossier open if needed) and reduce sequential queries in `handleGetActiveSession`.
    - *Verify:* Smaller JSON transfer size and faster cold/warm responses.

## P3 — Low-Impact Cleanup
14. **`PERF-14` Skip unused `authService.getSession()` on public GET calls** (`src/lib/auctionService.ts`, `src/lib/teamService.ts`)
    - *Deps:* None.
    - *AC:* Public read helpers do not await `supabase.auth.getSession()` unnecessarily.
    - *Verify:* All tests and build pass.


---

# Tasks — Auction Completion UX, Official Branding & DB Overload Fix (2026-12-24)

- [x] Inspect repository, docs, completion lifecycle, branding occurrences, and migration history.
- [x] Confirm exact root cause of `osl_calculate_combined_reserve` overload ambiguity.
- [x] Crop and export official Football Club RGUKT Ongole logo (`public/fc-rgukt-ongole-logo.png`) and favicon (`public/favicon.png`).
- [x] Update `index.html` title to `OSL Auctioneer` and link favicon / apple-touch-icon.
- [x] Update `Header.tsx`, `ProtectedRoute.tsx`, `LoginPage.tsx`, `CaptainLayout.tsx`, and `src/server/router.ts` branding.
- [x] Implement full-screen `AUCTION COMPLETED` experience in `LiveAuctionRoom.tsx` with `View Teams` button linking to `/teams`.
- [x] Create `database/migrations/023_fix_combined_reserve_overload.sql` (not applied to live DB).
- [x] Run unit tests (21/21 passing) and production build.
- [x] Update project documentation (`Requirements.md`, `Design.md`, `Tasks.md`, `Context.md`, `task_status.md`, `engineering-notes/feature-implementation-notes.md`).
- [ ] **Manual:** Apply `database/migrations/023_fix_combined_reserve_overload.sql` in Supabase SQL Editor.
- [ ] **Manual:** Verify saving Squad Composition & Purse Protection settings and live completion UX in production.


---

# Tasks — Upcoming Auction Setup Isolation & Highest Bidder Logo (2026-12-24)

- [x] Trace schema, backend, and frontend coupling between `/setup`, `/live`, and `/teams`.
- [x] Create `database/migrations/024_session_snapshot_isolation.sql` (not applied to live DB).
- [x] Update `src/server/routes/teamRoutes.ts` to overlay `session_teams` snapshots in `handleGetSquadMembers` and scope duplicate captain checks to `is_active = true`.
- [x] Update `src/server/routes/sessionRoutes.ts` to support setup-level pool base prices & increments.
- [x] Update `src/screens/AuctionSetup.tsx` to remove `Excluded / Historical Teams` + `Restore` and isolate `upcomingTeams` from active session state.
- [x] Update `src/screens/LiveAuctionRoom.tsx` to render `TeamLogo` next to `Bidding Team:` in Current Highest Bid card.
- [x] Add `tests/sessionSnapshotIsolation.test.ts`, run all tests, and run `npm run build`.
- [ ] **Manual:** Apply `database/migrations/024_session_snapshot_isolation.sql` in Supabase SQL Editor (after `023`).
- [ ] **Manual:** Verify all 7 isolation scenarios in live app after deployment.


---

# Tasks — Public Release Preparation (2026-12-29)

- [ ] **OSL-01:** Add root `LICENSE` (MIT, 2026 Revan Kumar Goud Bommagoni) and clarify branding/third-party asset exclusions in `README.md`.
- [ ] **OSL-02:** Update `.env.example` with all verified frontend, backend, and optional variables (placeholders only; leave `.env` untouched).
- [ ] **OSL-03:** Add HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `HSTS`, `CSP`) to `vercel.json` while preserving `/api/*` `Cache-Control`, Supabase, and Google Fonts/Material Symbols.
- [ ] **OSL-04:** Sanitize global HTTP `500` catch-all error responses in `src/server/router.ts` and add regression test coverage.
- [ ] **OSL-05:** Split `src/server/db.ts` into `getAnonServerSupabase()` and `getServiceRoleSupabase()`, update all consumers, and add/verify targeted tests.
- [ ] **Docs:** Create root `SECURITY.md` and add `Adaptability & Potential Use Cases` section to `README.md`.
- [ ] **Verify:** Run `npx tsc --noEmit`, `node --experimental-strip-types --test tests/*.test.ts`, `npm run build`, inspect `git diff`, and update `task_status.md` and `engineering-notes/feature-implementation-notes.md`.
