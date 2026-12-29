# Feature Implementation Notes — Final Pre-Auction Upgrade

## Baseline Findings (2026-12-22)
- Branch: `dev` (up to date with `origin/dev`).
- Pre-existing modification: `api/index.mjs` (generated build artifact from `scripts/build-api.mjs`).
- Baseline tests: 11/11 passing (`tests/captainAuthAndPhotos.test.ts`, `tests/purseProtection.test.ts`).
- Hardcoded 5-team assumptions found in:
  - `src/screens/AuctionSetup.tsx` (`5 Teams`, `5 Teams Configured`, `lg:grid-cols-5`)
  - `src/screens/TeamsSquads.tsx` (`lg:grid-cols-5`)
  - `src/screens/AuctionDashboard.tsx` (`xl:grid-cols-5`)
  - `src/screens/AuctionHistoryUnsold.tsx` (`across 5 franchises`, `the 5 participating franchises`)
  - `src/server/routes/sessionRoutes.ts` (`?? 5` fallback)
  - `database/migrations/018_captain_auth_and_photos.sql` (`team_purse_balances` used `CROSS JOIN auction_sessions`)

## Key Architectural Decisions
- Reused the existing `player-photos` Supabase Storage bucket with prefix `logos/<teamId>/...` so no new bucket provisioning is required in Supabase.
- Appended `logo_path` and `is_active` to the end of `team_purse_balances` so `CREATE OR REPLACE VIEW` remains strictly backward-compatible.
- Implemented exact staggered card layouts (3: 2+1, 5: 3+2) via explicit centered flexbox rows with calculated equal card width `calc((100% - (cols - 1) * gap) / cols)` rather than CSS Grid, guaranteeing mathematical centering of second-row cards beneath first-row gaps with zero empty placeholder elements.

## Verification Results (2026-12-22)
- **Unit tests**: `node --experimental-strip-types --test tests/captainAuthAndPhotos.test.ts tests/purseProtection.test.ts tests/teamLogosAndDynamicTeams.test.ts` — **15/15 passed**, 0 failed.
- **Type check & build**: `npm run build` (`tsc && vite build && node scripts/build-api.mjs`) — **succeeded** (533 modules transformed, `api/index.mjs` bundled).
- **Remaining manual verification**: Live browser testing against Supabase (logo upload/replace/remove, 3/4/5/6-team card visual alignment, team addition/deactivation/restoration, and live bidding) requires manually running `database/migrations/019_team_logos_and_dynamic_teams.sql` in the Supabase SQL Editor first.

## Team Logo Visibility & Card Layout Refinement (2026-12-23)
- **`src/components/TeamLogo.tsx`**: Added configurable `paddingClass` prop (default `p-0.5`, reduced from fixed `p-1`) and slightly higher-contrast neutral container (`bg-[#11161d]`) so emblems pop against dark cards while staying strictly `object-contain` with initials fallback.
- **`src/screens/LiveAuctionRoom.tsx`**: Tightened Auctioneer Controls card padding/gaps (`p-2`, `gap-1.5`) and enlarged each card's logo display from `w-14 h-14` (56×56px) to a full-width crest showcase (`w-full h-24 sm:h-28`, `text-2xl` initials fallback), preserving exact 3 (`2+1`), 4 (`2+2`), 5 (`3+2` staggered), and 6 (`3+3`) arrangements and all quick-bid/manual controls.
- **`src/screens/TeamsSquads.tsx`**:
  - Participating team cards: upgraded from `w-11 h-11` inline thumbnails to full-width prominent logo banners (`w-full h-24 sm:h-28`, `text-2xl` initials fallback) with active indicator dot overlaid top-right, keeping `CaptainAvatar` strictly on the captain name row.
  - Selected team header: enlarged franchise logo from `w-16 h-16` to `w-24 h-24 sm:w-28 sm:h-28` (`rounded-xl`, `text-3xl` initials fallback, subtle accent border).

## Circular Team Logos & Pool A/B Purse Reservation Fix (2026-12-23)
- **Root cause of ₹4,500 vs ₹4,000 Pool B reserve bug**:
  - Both `calculatePoolBReserveQuantity` (`src/utils/purseProtection.ts`) and `osl_calculate_reserved_purse` (migration `016`) calculated `GREATEST(rb, rs - ra) * pool_b_base_price`.
  - With `minSquadSize = 14`, `minPoolAPlayers = 4`, `minPoolBPlayers = 8`, and a team holding only its captain (`totalSquadSize = 1`, `poolACount = 0`, `poolBCount = 0`), `rs = 13`, `ra = 4`, so `rs - ra = 9`! That folded the extra flexible slot into Pool B, producing `9 × ₹500 = ₹4,500` instead of `8 × ₹500 = ₹4,000`, and failed to reserve Pool A slots at Pool A base price.
- **Corrected formulas**:
  - `remainingPoolASlots = max(0, requiredPoolA - poolACount)`
  - `remainingPoolBSlots = max(0, requiredPoolB - poolBCount)`
  - Active-lot exclusion subtracts `1` (clamped ≥ 0) ONLY from the pool matching `activeLotPool`.
  - `totalReserve = (reservedPoolASlots × poolABasePrice) + (reservedPoolBSlots × poolBBasePrice)`.
  - Bid affordability: `remainingPurse - proposedBid >= totalReserve`.
- **Exact Pool A Allocation (`database/migrations/020_pool_a_exact_allocation_and_reserve_fix.sql`)**:
  - Added `exact_pool_a_allocation BOOLEAN NOT NULL DEFAULT false` to `auction_sessions` and `auction_setup_settings`.
  - Enforced in both `evaluateBidEligibility` (UI) and `osl_record_bid` / `osl_mark_lot_sold` (DB): rejects Pool A bids when `poolACount >= requiredPoolA` with `"Pool A allocation complete: X/X players."`.
  - Added real-time feasibility warning in Auction Setup (`checkPoolAAllocationFeasibility`).
- **Circular Team Logos**:
  - Live Auctioneer Controls cards: centered circular logo (`w-24 h-24 sm:w-[104px] sm:h-[104px]`, `rounded-full`, `object-contain`) with compact `A: X/Y` / `B: X/Y` status and reserve breakdown tooltip.
  - Teams & Squads participating team cards (`w-20 h-20 sm:w-24 sm:h-24`, `rounded-full`) and selected team header (`w-24 h-24 sm:w-28 sm:h-28`, `rounded-full`). Individual player/captain photos unchanged.

## Phase-Aware Reserve Lifecycle & Full Circular Logo Rendering (2026-12-23)
- **Root cause**: `calculateReserveBreakdown` and `osl_calculate_combined_reserve` previously did not accept `active_stage`, so Pool A reserve remained locked even after `pool_a` and `pool_a_unsold` officially completed.
- **Authoritative phase-aware reserve (`src/utils/purseProtection.ts` + migration `021_phase_aware_reserve_lifecycle.sql`)**:
  - `pool_a` / `pool_a_unsold`: Pool A reserve (`max(0, reqA - allocA - (activeLot==='Pool A'?1:0)) × bpA`) + full Pool B reserve (`max(0, reqB - allocB) × bpB`).
  - `pool_b` / `pool_b_unsold`: Pool A reserve **released (₹0)**; Pool B reserve (`max(0, reqB - allocB - (activeLot==='Pool B'?1:0)) × bpB`).
  - `unsold_final` / `concluded`: Both reserves **released (₹0)**.
- **Pool-wise Reserve Display**: Live team cards now display `A: ₹X` and `B: ₹Y` right beneath Purse / Reserve, with tooltips showing exact slot math or release status.
- **Full Circular Logo Rendering (`src/components/TeamLogo.tsx`)**: Added `imageFit?: 'contain' | 'cover'` (default `'contain'`). Circular team logos in `LiveAuctionRoom.tsx` and `TeamsSquads.tsx` now pass `imageFit="cover" paddingClass="p-0"` so uploaded logos fill 100% of the circular frame with zero rectangular corners. Individual player/captain photos unchanged.

## Phase 2 Performance Optimization (2026-12-23)
- Implemented `PERF-01`–`PERF-08`, `PERF-11`–`PERF-12`, `PERF-14`; prepared `database/migrations/022_performance_indexes.sql` (`PERF-10`); documented manual region check (`PERF-09`) and deferred squad bid lazy-load (`PERF-13`).
- Collapsed **10-request** draw/sold/unsold/player-CRUD flows → **1 request**, **2-request** bid/undo flows → **1 request**, **9-request** bootstrap/refresh → **1 request (`GET /api/bootstrap`)**, and `/login` mount requests → **0**.
- Full details: [performance-optimization-results.md](performance-optimization-results.md).


---

## Auction Completion UX, Official Branding & DB Overload Fix (2026-12-24)

### Root Cause of `osl_calculate_combined_reserve` Error
- `database/migrations/020_pool_a_exact_allocation_and_reserve_fix.sql` created:
  `osl_calculate_combined_reserve(INT, INT, INT, INT, NUMERIC, NUMERIC, TEXT DEFAULT NULL)` (7 args).
- `database/migrations/021_phase_aware_reserve_lifecycle.sql` ran `CREATE OR REPLACE FUNCTION` with an 8th parameter (`p_session_stage TEXT DEFAULT NULL`), which in PostgreSQL added an **overloaded** 8-arg function instead of replacing the 7-arg function.
- `osl_record_bid` and `osl_mark_lot_sold` were updated in migration `021` to pass 8 args, so they resolved cleanly.
- `osl_update_squad_composition` (defined in migration `020`) was **not** updated in `021` and continued calling `osl_calculate_combined_reserve(..., NULL)` with 7 args (where the 7th arg is untyped `NULL` / `unknown`). Both the 7-arg and 8-arg overloads matched equally, throwing `is not unique`.

### Implementation Summary
- **Asset Processing:** Cropped the supplied `1080×1688` logo image to a centered `1080×1080` square (`X=0, Y=336`) and exported `public/fc-rgukt-ongole-logo.png` (`512×512`) and `public/favicon.png` (`128×128`).
- **UI Changes:**
  - `index.html`: Exact title `OSL Auctioneer`, favicon, and apple-touch-icon.
  - `src/components/Header.tsx`: Official crest beside `OSL Auctioneer`; updated Sign Out tooltip.
  - `src/components/ProtectedRoute.tsx`: Official crest + `OSL Auctioneer`.
  - `src/screens/LoginPage.tsx`: Official crest + `OSL Auctioneer`.
  - `src/components/CaptainLayout.tsx`: Official crest beside `OSL TEAMS PORTAL`.
  - `src/server/router.ts`: Health check service string updated to `OSL Auctioneer Backend API`.
  - `src/screens/LiveAuctionRoom.tsx`: Full-screen `AUCTION COMPLETED` hero view when `isAuctionFinished` is true, with `View Teams` CTA linking to `/teams`; removed old compact banner.
- **Database Migration Prepared (Not Applied):**
  - `database/migrations/023_fix_combined_reserve_overload.sql` drops the obsolete 7-arg overload and updates `public.osl_update_squad_composition` to call the 8-arg phase-aware `public.osl_calculate_combined_reserve` with explicit `NULL::TEXT` and `v_session.active_stage::TEXT`.


---

## Upcoming Auction Setup Isolation & Highest Bidder Logo (2026-12-24)

- **Coupling Root Cause:** `public.team_purse_balances` and `handleGetSquadMembers` read live mutable fields from `public.teams`, and `AuctionSetup.tsx` bound directly to active-session `state.teams`.
- **Snapshot Solution (`024_session_snapshot_isolation.sql`):**
  - Immutable `team_name`, `short_code`, `captain_name`, `captain_role`, `captain_photo_path`, `logo_path` columns added to `public.session_teams`.
  - `team_purse_balances` view updated to read from `st.*` snapshots.
  - Setup pool defaults added to `public.auction_setup_settings`.
  - `osl_remove_team` and `osl_update_team_logo` protect snapshot-referenced logos and allow safe removal from upcoming setup without breaking active/historical sessions.
  - `osl_create_and_start_session` atomically validates and snapshots the entire upcoming config into a new session.
- **UI:** Removed `Excluded / Historical Teams` + `Restore` from `AuctionSetup.tsx`, isolated team edits to `loadUpcomingTeams()`, and added active-session `TeamLogo` beside `Bidding Team:` on `/live`.


---

# Bug Fix — Manual Bid ₹1 Minimum Increment (2026-12-24)

- **Root cause:** `public.osl_record_bid` in Migration `021` checked `p_amount < (v_lot.current_bid + v_pool_config.min_bid_increment)` (rejecting bids below `current_bid + ₹500`). Frontend validation already allowed `> current_bid`.
- **Fix:** Prepared `database/migrations/025_allow_one_rupee_manual_bid_increment.sql` changing the check to `p_amount < (v_lot.current_bid + 1.00)` while preserving `FOR UPDATE` locking, exact Pool A allocation, phase-aware combined reserve check, and quick-bid `+₹500` / `+₹1,000` buttons.
- **UI:** Updated `LiveAuctionRoom.tsx` validation message to state the exact minimum valid bid (`currentBid + 1`).


---

# Public Release Preparation Implementation Notes (2026-12-29)

- **Branch:** `dev` (`5c63f89f622b5b41f4a590b903c9df2609b44675`), approved by user prior to pushing and opening a PR to `origin/main`.
- **Supabase Client Separation (`OSL-05`):**
  - Removed the overloaded `getServerSupabase()` / `serverSupabase` singleton that silently used `SUPABASE_SERVICE_ROLE_KEY`.
  - Added `getAnonServerSupabase()` / `anonServerSupabase` (strictly anon/publishable key, never service role), `getServiceRoleSupabase()` (strictly `SUPABASE_SERVICE_ROLE_KEY`, throws if missing or placeholder), `isServiceRoleConfigured()`, and `resetServerSupabaseClients()`.
  - Updated `src/server/auth.ts` (`auth.getUser`) and all public read routes (`lotRoutes.ts`, `playerRoutes.ts`, `poolRoutes.ts`, `sessionRoutes.ts`, `teamRoutes.ts`) to use `anonServerSupabase`.
  - Reserved `getServiceRoleSupabase()` strictly for `src/server/routes/captainRoutes.ts` (Auth Admin API + restricted `app_captain_users`/`app_admin_users` checks) and `src/server/routes/sessionRoutes.ts` (`handleResetEntireAuctionData` Storage cleanup, with authenticated admin client fallback).
  - Updated `getAuthenticatedServerSupabase()` to fall back strictly to `getAnonServerSupabase()` when no token is provided.
- **Error Sanitization (`OSL-04`):**
  - Updated `src/server/router.ts` global `catch` block to return `{ error: 'Internal Server Error', message: 'An unexpected server error occurred.' }` while retaining full server-side `console.error` logging.
  - Updated `sendResponse()` to sanitize `data.message` on `statusCode >= 500`.
  - **Bug discovered & fixed during `OSL-04` verification:** `reply()` in `handleApiRequest` referenced `timings` from `const { promise, timings } = runWithRequestTiming(...)` before initialization (Temporal Dead Zone), causing synchronous responses (such as `404 Not Found` and `GET /api/health`) to throw `ReferenceError: Cannot access 'timings' before initialization`. Replaced with the existing `getRequestTimings()` helper from `src/server/timing.ts`.
- **HTTP Security Headers (`OSL-03`):**
  - Configured `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=63072000; includeSubDomains`, and a compatible `Content-Security-Policy` on `/(.*)` in `vercel.json`, preserving `/api/(.*)` `Cache-Control: no-store, max-age=0`.
  - Note: `'unsafe-inline'` is retained in `style-src` for Tailwind/inline styles in `index.html`; `script-src 'self'` has no `'unsafe-inline'`.
