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
