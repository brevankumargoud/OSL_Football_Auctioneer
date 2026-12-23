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
