# Requirements — Final Pre-Auction Upgrade

## 1. Dedicated Team Logos
- Each team has a dedicated `logo_path` independent of the captain's player photograph (`captain_photo_path` / `players.photo_path`).
- Administrators can upload, replace, preview, and remove a team logo.
- Supported formats: JPEG, PNG, and WebP, up to 5 MB, validated by both MIME type and file signature (magic bytes) on the backend.
- Fallback: When a team has no logo (or the image fails to load), render team initials or a neutral emblem — **never** the captain's photograph.
- Display logos in team-oriented views: Auctioneer Controls team cards, Teams & Squads team cards and squad header, Auction Setup team cards, Auction Dashboard team budgets, Captain Portal team badge, and Auction History winning-team attribution.
- Preserve player/captain photographs in individual player-oriented views: captain row in Teams & Squads, individual player cards, Player Dossier modal, and active auction block candidate photo.

## 2. Dynamic Team Management
- Remove all assumptions of exactly five teams, fixed team IDs, or fixed team names.
- Administrators can view, add, edit (name, captain name, captain role, logo), remove (from upcoming participation), and restore teams.
- Minimum viable participating team count: **2 teams**.
- Team removal safety:
  - **Active auction (`live` / `paused`)**: Block removal with a clear explanation.
  - **Historically referenced teams** (referenced in `team_squad_members`, `auction_lots`, `bids`, `purse_ledger`, or `app_captain_users`): Soft-deactivate (`is_active = false`) and exclude from future sessions while preserving all historical records.
  - **Unused teams** (zero historical references): Safely remove from `session_teams` and delete.
- Session-specific participation (`public.session_teams`) ensures adding or removing teams for a future session never alters historical sessions, bids, squads, or purses.
- Non-participating or removed teams cannot place bids or win lots in the backend.

## 3. Live Auctioneer Controls Redesign
- Replace horizontal team bars with compact rectangular team cards inside the existing Auctioneer Controls panel width.
- Each card displays: Team logo (`object-contain`, uncropped), Team name, Captain name, Remaining purse, Squad count, Reserved purse, Selected status badge, Leading status badge, `+₹500` quick-bid button, and `+₹1,000` quick-bid button.
- Exact desktop arrangements based on actual participating team count:
  - **3 teams**: 2 on Row 1, 1 centered on Row 2 beneath the gap.
  - **4 teams**: 2 on Row 1, 2 on Row 2 (aligned).
  - **5 teams**: 3 on Row 1, 2 centered on Row 2 beneath the gaps between Row 1 cards.
  - **6 teams**: 3 on Row 1, 3 on Row 2 (aligned).
  - **Other counts**: Balanced centered wrapping rows with equal card widths.
- Quick-bid buttons call `e.stopPropagation()` so clicking never accidentally triggers card selection.
- Selected and Leading states are distinct, text-labeled (not color-only), and can coexist.
- Manual bid input, Place Bid, Undo Last Bid, Mark Sold, and Mark Unsold remain intact below the team cards.

## 4. Preserved Existing Behaviour
- Team-specific `+₹500` and `+₹1,000` quick bids and manual bid entry.
- Undo Last Bid, Mark Sold, and Mark Unsold.
- Configurable minimum squad size and optional minimum Pool A / Pool B requirements.
- Dynamic Pool B reserved purse calculations.
- Captain and retained-player exclusions from Pool A / Pool B counts.
- Per-session purse isolation, auction stop, and session history.

---

# Requirements — Phase 1 Performance Optimization

## 5. Performance Targets & SLA
- **Primary objective:** Every critical auctioneer user action must complete in **< 1,000 ms end-to-end** (from user interaction until the UI reflects the server-confirmed result).
- **Critical operations covered:**
  1. Draw a player (`POST /api/lots/draw`)
  2. Record a bid (`POST /api/lots/:id/bid`)
  3. Undo last bid (`POST /api/lots/:id/undo-bid`)
  4. Mark a player sold (`POST /api/lots/:id/sold`)
  5. Mark a player unsold (`POST /api/lots/:id/unsold`)
  6. Add a player (`POST /api/players`)
  7. Edit player details (`PATCH /api/players/:id`)
  8. Comparable management operations (delete player, session load/refresh).

## 6. Measurement Criteria
- Track end-to-end wall-clock latency, HTTP request count per action, cumulative request duration, `Server-Timing` breakdown (`auth`, `db`, `total`), payload sizes, and React render frequency.
- Report cold-start latency separately from warm **p50 (median)** and **p95** over 10 equivalent runs.
- Do not confuse cumulative duration of parallel requests with wall-clock action latency.

## 7. Correctness & Concurrency Constraints
- Zero relaxation of PostgreSQL `FOR UPDATE` row locks, partial unique indexes (`idx_one_active_lot_per_session`, `idx_unique_sold_player_per_session`), or `SECURITY DEFINER` admin checks inside RPCs.
- All financial calculations (purse remaining, Pool A/B reserves, exact Pool A allocation, squad composition) remain authoritatively validated on the backend/database.
- Targeted frontend state updates must derive from **server-confirmed mutation responses**, never speculative client-only writes for financial transitions.
- See [performance-audit.md](engineering-notes/performance-audit.md) for the full Phase 1 audit report.


---

# Requirements — Auction Completion UX, Official Branding & DB Overload Fix (2026-12-24)

## Workstream A: Full-Screen Auction Completion Experience
- Replace the small top notification banner on `/live` with a full-screen completion view when the authoritative session completion state (`active_stage === 'concluded' || status === 'completed'`) is true.
- Display a prominent `AUCTION COMPLETED` heading, supporting message, official Football Club RGUKT Ongole crest, subtle football pitch geometry, and a prominent `View Teams` button navigating to `/teams`.
- Preserve normal `/live` UI during active auctions and ensure refreshes after completion stay on the completion screen.

## Workstream B: Official Football Club RGUKT Ongole Branding
- Add the official Football Club RGUKT Ongole logo asset (`public/fc-rgukt-ongole-logo.png`, cropped square from the supplied official image) and favicon (`public/favicon.png`).
- Display `[Official Logo] OSL Auctioneer` in the top-left header, login page, and auth loading screen, preserving aspect ratio on dark backgrounds.
- Serve the official logo as the browser favicon and `apple-touch-icon`.

## Workstream C: Application-Wide Naming Update
- Replace user-facing occurrences of `OSL Auction Engine` with `OSL Auctioneer`.
- Set browser tab title in `index.html` to exactly `OSL Auctioneer`.
- Preserve internal identifiers (`package.json` name, DB objects, API contracts, historical migration filenames).

## Workstream D: Squad Composition & Purse Protection DB Error Fix
- Resolve `function osl_calculate_combined_reserve(integer, integer, integer, integer, numeric, numeric, unknown) is not unique` when saving `SQUAD COMPOSITION & PURSE PROTECTION` settings.
- Prepare a non-destructive, idempotent SQL migration for manual execution against the shared production/live database.


---

# Requirements — Upcoming Auction Setup Isolation, Team Deletion & Highest Bidder Logo (2026-12-24)

- **Workstream A (Complete Team Removal in Setup):** Deleting a team in `/setup` removes it completely from upcoming auction configuration. No `Excluded / Historical Teams` section or `Restore` action is shown in `/setup`, while active/historical session records remain preserved.
- **Workstream B (Setup vs Active Session Isolation):** Edits to team names, logos, captains, players, pool prices, purse, and squad rules in `/setup` must never mutate active or completed sessions (`/live` and `/teams`).
- **Workstream C (Atomic Start Auction Boundary):** `Start Auction` (`osl_create_and_start_session`) validates upcoming config and atomically snapshots teams, players, pool prices, purse, and squad composition into a new session.
- **Additional UX:** Display the current highest bidder's `TeamLogo` immediately beside `Bidding Team:` in the Current Highest Bid card on `/live`, sourced strictly from the active session's `state.teams`.


---

# Requirements — Public Release Preparation (2026-12-29)

Scope limited strictly to the approved public-release remediation items:

- **OSL-01 (MIT License):** Add root `LICENSE` with standard MIT wording for `Copyright (c) 2026 Revan Kumar Goud Bommagoni`, and clarify in `README.md` that institutional branding (`public/fc-rgukt-ongole-logo.png`, `public/favicon.png`) and third-party seed images remain subject to their respective ownership and licensing terms.
- **OSL-02 (`.env.example`):** Document all verified frontend, backend, and optional environment variables with safe placeholders and explicit server-only secret warnings. Do not modify local `.env`.
- **OSL-03 (HTTP Security Headers):** Configure `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`, and a compatible `Content-Security-Policy` in `vercel.json` while preserving `/api/*` `Cache-Control`, Supabase connectivity, Google Fonts, and Material Symbols.
- **OSL-04 (Internal Error Sanitization):** Prevent raw `err.message` exposure in `src/server/router.ts` HTTP `500` catch-all responses while preserving safe server-side logging, intentional application errors, and response shapes. Add targeted regression tests.
- **OSL-05 (Supabase Client Separation):** Split `src/server/db.ts` into `getAnonServerSupabase()` (for unauthenticated/public reads and `auth.getUser(token)`) and `getServiceRoleSupabase()` (strictly for Auth Admin API / restricted tables / Storage cleanup). Do not weaken RLS or modify migrations.
- **Root `SECURITY.md`:** Add a concise public-facing vulnerability disclosure policy without inventing unverified contact addresses or SLA timelines.
- **README `Adaptability & Potential Use Cases`:** Add a concise, honest section noting that OSL Auctioneer is built for OSL and may be adapted with modifications and testing for other auction workflows.
