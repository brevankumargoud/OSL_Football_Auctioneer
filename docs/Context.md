# Context — OSL Auction Engine

## Stack & Architecture
- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, React Router v6, Motion.
- **Backend**: Node HTTP router (`src/server/router.ts`), bundled to `api/index.mjs` via `scripts/build-api.mjs` for Vercel serverless deployment.
- **Database & Storage**: Supabase PostgreSQL (`database/osl_schema.sql` + migrations `001`–`019`) and Supabase Storage bucket `player-photos`.
- **Auth**: Supabase Auth with `app_admin_users` (admins/auctioneers) and `app_captain_users` (read-only captains bound to a team).

## Key Data Relationships
- `public.teams` holds franchise identity: `id`, `name`, `short_code`, `captain_name`, `captain_role`, `captain_photo_path` (individual captain portrait), `logo_path` (dedicated team emblem), `is_active` (participation flag).
- `public.session_teams` links each `auction_sessions` row to its participating `teams` rows, isolating historical sessions from future team additions/removals.
- `public.team_purse_balances` computes per-session purse and squad counts joined through `session_teams`.
- `public.players` and `public.team_squad_members` keep captain and retained-player photos completely independent from `teams.logo_path`.

## Key Components & Modules
- `src/utils/teamCardLayout.ts`: Pure layout helper grouping any team count into centered rows (3→2+1, 4→2+2, 5→3+2, 6→3+3).
- `src/components/TeamLogo.tsx`: Dedicated team logo component (`object-contain`, initials fallback, never captain photo).
- `src/screens/LiveAuctionRoom.tsx`: Hosts compact rectangular team cards inside Auctioneer Controls plus manual bid, undo, sold, and unsold controls below.
- `src/screens/AuctionSetup.tsx`: Team CRUD, separate logo & captain photo management, pool prices, squad rules, and session launch.
- `src/screens/TeamsSquads.tsx`, `src/screens/AuctionDashboard.tsx`, `src/screens/AuctionHistoryUnsold.tsx`, `src/components/CaptainLayout.tsx`: Updated to use `TeamLogo` and dynamic team counts.

## Constraints & Decisions
- Unrelated local changes in `api/index.mjs` are preserved and regenerated via `npm run build`.
- No automatic Git commit, push, deploy, or live database mutations.
- Migration `019_team_logos_and_dynamic_teams.sql` must be applied manually in Supabase SQL Editor.

## Phase 1 Performance Audit Context (2026-12-23)
- **Target SLA:** Every critical auctioneer action completes in **< 1,000 ms end-to-end**.
- **Root cause pattern:** Live latency (1.65s–4.14s) is dominated by request amplification (`AuctionContext.loadDatabaseData()` = 1 + 8 requests called after almost every mutation), sequential double-auth checks (`src/server/auth.ts`), redundant pre-flight reads in `lotRoutes.ts`, 2-round-trip bid/undo calls, and an unfiltered `SELECT * FROM players` in `playerRoutes.ts`.
- **Realtime / Polling:** None currently; synchronization is pull-based.
- **Deployment topology:** Catch-all Vercel Node serverless function (`api/index.mjs` via `vercel.json` rewrite) talking to Supabase Auth & PostgREST over HTTP. Function region vs. DB region parity should be checked in Phase 2 (`PERF-09`).
- **Safety boundary:** Phase 1 made **zero** source code, schema, dependency, or deployment changes. Full audit: [performance-audit.md](engineering-notes/performance-audit.md).


## Auction Completion UX, Official Branding & DB Overload Fix Context (2026-12-24)
- **Official Assets:** `public/fc-rgukt-ongole-logo.png` (512×512) and `public/favicon.png` (128×128), cropped from the official Football Club RGUKT Ongole crest supplied by the user.
- **Branding:** Browser title is `OSL Auctioneer`; user-facing `OSL Auction Engine` references replaced with `OSL Auctioneer` while preserving internal identifiers (`package.json`, DB objects, API routes, historical migrations).
- **Completion Screen:** `LiveAuctionRoom.tsx` renders a full-screen completion view when `activeStage === 'concluded' || activeSession?.status === 'completed'`, linking directly to `/teams`.
- **DB Overload Fix (Manual Apply Required):** `database/migrations/023_fix_combined_reserve_overload.sql` resolves the 7-arg vs 8-arg `osl_calculate_combined_reserve` PostgreSQL overload ambiguity caused by migrations `020` and `021`. **Do not execute automatically against the live DB.**


## Upcoming Auction Setup Isolation Context (2026-12-24)
- **Migration `024_session_snapshot_isolation.sql`** adds immutable team snapshot columns to `public.session_teams` and setup-level pool defaults to `public.auction_setup_settings`.
- **Frontend:** `AuctionSetup.tsx` reads `upcomingTeams` via `GET /api/teams` (`is_active = true`) and no longer renders `Excluded / Historical Teams` or `Restore`.
- **Live Auction UX:** `LiveAuctionRoom.tsx` renders `TeamLogo` beside `Bidding Team:` using the active session's `state.teams` snapshot (zero extra API calls).
- **Manual Action Required:** Apply `023_fix_combined_reserve_overload.sql` and `024_session_snapshot_isolation.sql` manually in Supabase SQL Editor.


## Public Release Preparation Context (2026-12-29)
- **Branch:** `dev` (`5c63f89f622b5b41f4a590b903c9df2609b44675`), authorized by user (will later be pushed and merged to `origin/main` via PR).
- **Approved scope:** `OSL-01` (MIT `LICENSE` + asset exclusions), `OSL-02` (complete `.env.example`), `OSL-03` (HTTP security headers in `vercel.json`), `OSL-04` (sanitize HTTP `500` error messages in `src/server/router.ts`), `OSL-05` (separate `getAnonServerSupabase()` and `getServiceRoleSupabase()`), root `SECURITY.md`, and README `Adaptability & Potential Use Cases`.
- **Excluded:** Seed data anonymization, third-party image replacement, rate limiting, player-photo magic-byte validation, RPC auth changes, CI/CD workflows, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `package.json` changes, DB migrations, and refactoring.
