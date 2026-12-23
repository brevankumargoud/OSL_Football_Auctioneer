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
