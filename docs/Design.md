# Design — Final Pre-Auction Upgrade

## 1. Database Changes (`database/migrations/019_team_logos_and_dynamic_teams.sql`)
- **`public.teams`**:
  - `logo_path TEXT NULL`: Dedicated team logo Storage object path in `player-photos` bucket (`logos/<teamId>/<ts>-<rand>.<ext>`). Independent of `captain_photo_path`.
  - `is_active BOOLEAN NOT NULL DEFAULT true`: Controls participation in future sessions without deleting historical rows.
- **`public.session_teams`**:
  - Composite PK `(session_id, team_id)` referencing `auction_sessions(id)` and `teams(id) ON DELETE RESTRICT`.
  - Tracks exact participating teams per session.
  - Backward-compatible backfill populates existing sessions from their historical records (`team_squad_members`, `auction_lots`, `bids`, `purse_ledger`), or all teams if a session has no rows yet.
  - RLS enabled: read-only for clients; mutated only via `SECURITY DEFINER` admin RPCs.
- **`public.team_purse_balances` view**:
  - Updated to join `teams` and `auction_sessions` through `session_teams` instead of `CROSS JOIN`.
  - Appends `logo_path` and `is_active` at the end of the column list to preserve backward compatibility.

## 2. Backend RPCs & API Endpoints
All RPCs are `SECURITY DEFINER`, require `is_auction_admin()`, and pin `SET search_path = public, auth, pg_temp`.
- `osl_update_team_logo(p_team_id, p_logo_path)` → `POST /api/teams/:id/logo`, `DELETE /api/teams/:id/logo`
- `osl_create_team(p_name, p_captain_name, p_captain_role, p_short_code, p_logo_path)` → `POST /api/teams`
- `osl_remove_team(p_team_id, p_session_id)` → `DELETE /api/teams/:id`
- `osl_restore_team(p_team_id, p_session_id)` → `POST /api/teams/:id/restore`
- `osl_create_and_start_session` updated to snapshot only `is_active = true` teams into `session_teams` (requiring ≥ 2 active teams).
- `osl_record_bid` and `osl_mark_lot_sold` updated to verify team membership in `session_teams` for the lot's session.

## 3. Logo Storage & Fallback Strategy
- Reuses existing `player-photos` Supabase Storage bucket and admin Storage RLS policies (`logos/<teamId>/...` prefix).
- Backend validates MIME type, 5 MB limit, and magic bytes (`JPEG`, `PNG`, `WebP`).
- Old logo objects are removed only after the DB reference succeeds and only when replacing/removing the logo.
- Frontend `TeamLogo` component renders `<img className="object-contain" />` inside a subtle neutral frame and falls back strictly to team initials (`shortCode` or derived initials) on missing or broken URLs.

## 4. Responsive Team Card Layout Strategy (`src/utils/teamCardLayout.ts`)
- Groups teams into explicit rows derived purely from `teams.length`:
  - `3` → `[2, 1]` with `columnsPerRow = 2`
  - `4` → `[2, 2]` with `columnsPerRow = 2`
  - `5` → `[3, 2]` with `columnsPerRow = 3`
  - `6` → `[3, 3]` with `columnsPerRow = 3`
  - Other counts → balanced rows using `columnsPerRow = count <= 2 ? 2 : 3`
- Each desktop row uses `flex justify-center gap-2.5` with equal card width `calc((100% - (cols - 1) * gap) / cols)`. Because the shorter second row is centered with identical card width and gap, cards in Row 2 mathematically center beneath the gaps between Row 1 cards (both 2+1 and 3+2!).
- Below `sm` breakpoint, cards gracefully wrap/stack for readability without horizontal overflow.

---

# Design — Phase 1 Performance Audit & Optimization Architecture

Full evidence and sequence diagrams live in [performance-audit.md](engineering-notes/performance-audit.md).

## 5. Identified Core Bottlenecks (Code-Verified)
- **Full 9-request reload waterfall:** `AuctionContext.loadDatabaseData()` fetches `GET /api/sessions/active` followed sequentially by 8 parallel requests (`balances`, `squads`, `lots/active`, `players`, `players?scope=staging`, `lots/history`, `pool-configurations`, `setup/settings`) and is called after nearly every mutation (`drawNextPlayer`, `markLotSold`, `markLotUnsold`, player CRUD).
- **Double remote auth check + triple DB admin check:** `verifyUserAuth()` (`src/server/auth.ts`) calls `auth.getUser(token)` + `rpc('is_auction_admin')` sequentially on every admin request; RPCs call `is_auction_admin()` again internally.
- **Redundant pre-flight queries & separate hydration:** `handleDrawNextPlayer` makes 7 sequential Supabase calls; `handleMarkLotSold` / `handleMarkLotUnsold` pre-read `auction_lots` before RPCs that lock and re-validate the same row.
- **Two-round-trip bid / undo:** `recordBid` and `undoLastBid` await the RPC and then call `GET /api/lots/active`.
- **Unfiltered `players` scan & 3× `pool_configurations` fetch:** `handleGetPlayers` executes `SELECT * FROM players` without a `session_id` filter in 3 sequential phases.

## 6. Target Optimized Architecture (Phase 2)
- **Authoritative single-round-trip mutations:**
  - `POST /api/lots/draw` returns hydrated lot (and updated session if auto-started); client calls `SET_ACTIVE_LOT` directly (10 → 1 request).
  - `POST /api/lots/:id/bid` and `/undo-bid` return updated lot snapshot/bid entry; client patches active lot directly (2 → 1 request).
  - `POST /api/lots/:id/sold` and `/unsold` remove redundant pre-flight reads and return compact authoritative deltas (balance row, player status, history/queue entry); client updates state directly without `loadDatabaseData(true)` (10 → 1 request).
  - Player CRUD returns authoritative staged player row; client updates `stagingPlayers` directly (10 → 1 request).
- **Short-TTL server-side auth cache (`src/server/auth.ts`):** Cache verified `(userId, isAdmin, isCaptain, captainTeamId)` by SHA-256 token hash for 15–30s (capped by token `exp`). PG RPCs remain defense-in-depth enforcing `is_auction_admin()` directly in SQL.
- **Consolidated `GET /api/bootstrap`:** Single parallel server-side fetch returning session, balances, squads, active lot, players, staging players, history, pool configs (once), and setup settings for initial load/manual refresh (9 → 1 HTTP request).
- **SQL & query fixes:** Filter `players` by `session_id` and parallelize `handleGetPlayers` queries; evaluate composite indexes via `EXPLAIN ANALYZE` in Phase 2.
- **Frontend rendering hygiene:** Gate `AuctionProvider` fetch on authentication (skip on `/login`), memoize `AuctionContext` value and `LiveAuctionRoom` derived arrays/maps.
- **Instrumentation:** Lightweight `Server-Timing` header (`auth`, `db`, `total`) + structured JSON timing logs + dev `performance.mark/measure` hooks.


---

# Design — Auction Completion UX, Official Branding & DB Overload Fix (2026-12-24)

## 1. Full-Screen Completion View (`src/screens/LiveAuctionRoom.tsx`)
- Uses the existing authoritative guard `const isAuctionFinished = activeStage === 'concluded' || activeSession?.status === 'completed';`.
- Returns a full-viewport (`min-h-[calc(100vh-4rem)]`) hero layout after the draft/no-session guard, removing the old compact banner.
- Visual elements: subtle inline SVG pitch markings, radial neon-green (`#C7F36B`) glow, official club crest with subtle pulse, trophy badge, `AUCTION COMPLETED` heading, session-aware supporting copy, and a `Link` button to `/teams`.
- Does not introduce any new completion flag or alter `AuctionContext` state restoration.

## 2. Official Branding & Assets (`public/`, `index.html`, `src/components/Header.tsx`)
- Source image (`1080×1688`) was center-cropped around the non-black crest bounding box (`X=0, Y=336, Side=1080`) into:
  - `public/fc-rgukt-ongole-logo.png` (`512×512` PNG)
  - `public/favicon.png` (`128×128` PNG)
- `index.html` sets `<title>OSL Auctioneer</title>`, `<link rel="icon" type="image/png" href="/favicon.png" />`, and `<link rel="apple-touch-icon" href="/fc-rgukt-ongole-logo.png" />`.
- Updated `Header.tsx`, `LoginPage.tsx`, `ProtectedRoute.tsx`, and `CaptainLayout.tsx` to render `/fc-rgukt-ongole-logo.png` with `object-contain` and circular framing.

## 3. Root Cause & DB Fix (`database/migrations/023_fix_combined_reserve_overload.sql`)
- **Root Cause:** Migration `020` created a 7-arg `osl_calculate_combined_reserve(..., p_active_lot_pool TEXT DEFAULT NULL)`. Migration `021` ran `CREATE OR REPLACE FUNCTION` with an 8th parameter (`p_session_stage TEXT DEFAULT NULL`), which in PostgreSQL **creates an overload** instead of replacing the 7-arg function. `osl_record_bid` and `osl_mark_lot_sold` were updated in `021` to pass 8 args, but `osl_update_squad_composition` (from `020`) kept calling it with 7 args where arg 7 is untyped `NULL` (`unknown`), matching both overloads equally.
- **Fix:** Migration `023` drops the obsolete 7-arg overload (`DROP FUNCTION IF EXISTS public.osl_calculate_combined_reserve(INT, INT, INT, INT, NUMERIC, NUMERIC, TEXT);`) and updates `public.osl_update_squad_composition` to pass all 8 args explicitly (`NULL::TEXT, v_session.active_stage::TEXT`), ensuring both unambiguous resolution and phase-aware reserve consistency.


---

# Design — Upcoming Auction Setup Isolation & Snapshot Architecture (2026-12-24)

## Root Cause of Coupling
- `public.session_teams` stored only `(session_id, team_id, added_at)`.
- `public.team_purse_balances` joined `session_teams` to mutable `public.teams` for name, short code, captain, captain photo, and logo.
- `handleGetSquadMembers` joined `team:teams(...)` directly.
- `AuctionSetup.tsx` read `state.teams` (active session) and called `refreshData()` after team edits, and displayed an `Excluded / Historical Teams` section with `Restore`.

## New Ownership Boundaries
| Scope | Source of Truth |
|---|---|
| **Upcoming Auction Setup (`/setup`)** | `public.teams` (`is_active = true`), `public.staging_players`, `public.auction_setup_settings` (incl. `pool_a/b_base_price`, `pool_a/b_min_increment`) |
| **Active & Completed Sessions (`/live`, `/teams`, `/history`)** | `public.auction_sessions`, `public.session_teams` (**immutable snapshot columns**), session-scoped `public.players`, `public.pool_configurations`, `public.team_squad_members`, `public.purse_ledger`, `public.auction_lots`, `public.bids` |

## Migration `024_session_snapshot_isolation.sql`
- Adds immutable snapshot columns to `public.session_teams` and backfills existing rows.
- Updates `public.team_purse_balances` view to read strictly from `st.*` snapshot columns.
- Adds setup-level pool defaults to `public.auction_setup_settings`.
- Updates `osl_update_team_logo` and `osl_remove_team` to protect logos referenced by any `session_teams` snapshot and allow removing teams from upcoming setup without affecting active/historical sessions.
- Updates `osl_create_and_start_session` to atomically snapshot all upcoming config into the new session in a single PostgreSQL transaction.


---

# Design — Public Release Preparation (2026-12-29)

## 1. Supabase Client Separation (`src/server/db.ts`)
- Replace the overloaded `getServerSupabase()` / `serverSupabase` singleton (which silently fell back to `SUPABASE_SERVICE_ROLE_KEY`) with:
  - `getAnonServerSupabase()`: cached singleton initialized strictly with `SUPABASE_ANON_KEY` / `VITE_SUPABASE_ANON_KEY` / `PUBLISHABLE_KEY` (never `SUPABASE_SERVICE_ROLE_KEY`).
  - `getServiceRoleSupabase()`: cached singleton initialized strictly with `SUPABASE_SERVICE_ROLE_KEY`; throws if not configured so privileged callers fail explicitly rather than silently downgrading or leaking privilege.
  - `isServiceRoleConfigured()`: boolean helper checking `SUPABASE_SERVICE_ROLE_KEY`.
- Consumer classification:
  - **Anon client:** `src/server/auth.ts` (`auth.getUser(token)`), `src/server/routes/lotRoutes.ts` (public reads + fallback), `src/server/routes/playerRoutes.ts` (`handleGetPlayers`), `src/server/routes/poolRoutes.ts` (`handleGetPoolConfigurations`), `src/server/routes/sessionRoutes.ts` (`handleGetActiveSession`, `handleGetSetupSettings`), `src/server/routes/teamRoutes.ts` (`handleGetTeamPurseBalances`, `handleGetSquadMembers`, `handleGetTeams`).
  - **Service-role client:** `src/server/routes/captainRoutes.ts` (Auth Admin API + restricted `app_captain_users` / `app_admin_users` lookups) and `src/server/routes/sessionRoutes.ts` (`handleResetEntireAuctionData` Storage cleanup, falling back to the authenticated admin client if service role is not configured).

## 2. Error Sanitization (`src/server/router.ts`)
- In the global `catch` block, log the full error server-side (`console.error`) and return `{ error: 'Internal Server Error', message: 'An unexpected server error occurred.' }` (never raw `err.message`).
- In `sendResponse()`, for `statusCode >= 500`, sanitize `data.message` if present so accidental internal messages are not leaked.
- Export `sendResponse` / error-sanitization behavior or make `handleApiRequest` testable via mock `IncomingMessage`/`ServerResponse` in Node tests.

## 3. HTTP Security Headers (`vercel.json`)
- Preserve existing `/api/(.*)` `Cache-Control: no-store, max-age=0`.
- Apply baseline headers globally (`source: "/(.*)"`):
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  - `Content-Security-Policy`: allows `'self'`, `'unsafe-inline'` styles (Tailwind/inline `<style>` in `index.html`), Google Fonts (`https://fonts.googleapis.com`, `https://fonts.gstatic.com`), Supabase (`https://*.supabase.co`, `wss://*.supabase.co`), and `https://lh3.googleusercontent.com` / `data:` / `blob:` images, with `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`.

## 4. Public-Release Documentation & License
- Root `LICENSE`: verbatim standard MIT License (`Copyright (c) 2026 Revan Kumar Goud Bommagoni`).
- Root `SECURITY.md`: concise vulnerability disclosure policy with safe contact placeholder.
- `.env.example`: frontend (`VITE_*`), backend/server-only (`SUPABASE_*`, `PUBLISHABLE_KEY`), and optional runtime (`CORS_ALLOWED_ORIGINS`, `PORT`, `HOST`) sections verified directly from source references.
- `README.md`: add `Adaptability & Potential Use Cases` and `License & Third-Party Assets` sections.
