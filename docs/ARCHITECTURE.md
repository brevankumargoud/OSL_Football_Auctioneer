# Architecture Overview

**OSL Auctioneer** is a **Vite + React + TypeScript** single-page application paired with a **custom Node.js HTTP API** (`src/server/router.ts`) and backed by **Supabase** (PostgreSQL, Auth, and Storage).

---

## 1. Frontend Architecture & Routing

The frontend entry point (`src/main.tsx` → `src/App.tsx`) wraps the application in:
1. `AuthProvider` (`src/context/AuthContext.tsx`) — manages Supabase Auth session state, concurrent-safe admin (`app_admin_users`) and captain (`app_captain_users`) role verification, and recoverable transient error states.
2. `ToastProvider` (`src/context/ToastContext.tsx`) — manages application-wide toast notifications (used on Dashboard, Setup, and Teams & Squads; intentionally omitted on `/live` so live bidding relies solely on confirmation modals and inline status feedback).
3. `AuctionProvider` (`src/context/AuctionContext.tsx`) — gated on verified authentication (`/login` triggers zero API calls), hydrates auction state via consolidated `GET /api/bootstrap` (`teams`, `upcomingTeams`, `players`, `stagingPlayers`, `activeSession`, `activeLot`, `poolConfigs`, `poolAUnsoldQueue`, `poolBUnsoldQueue`, `setupSettings`), and exposes memoized mutation actions.
4. `BrowserRouter` (`react-router-dom`) + `ScrollToTop` (`src/components/ScrollToTop.tsx`).

### Route Map
| Path | Component | Layout | Access |
| :--- | :--- | :--- | :--- |
| `/login` | `LoginPage` | Standalone | Public |
| `/` | `AuctionDashboard` | `AuthenticatedLayout` | Admin (`allowedRoles={['admin']}`) |
| `/live` | `LiveAuctionRoom` | `AuthenticatedLayout` | Admin (`allowedRoles={['admin']}`) |
| `/history` | `AuctionHistoryUnsold` | `AuthenticatedLayout` | Admin (`allowedRoles={['admin']}`) |
| `/setup` | `AuctionSetup` | `AuthenticatedLayout` | Admin (`allowedRoles={['admin']}`) |
| `/teams` | `TeamsSquads` | `RoleAwareTeamsLayout` | Admin (`AuthenticatedLayout`) or Captain (`CaptainLayout`) |
| `*` | Redirect to `/` | — | Fallback (captains redirected to `/teams`, unauthenticated to `/login`) |

### Layout, Transitions & Shared Components
- **`AuthenticatedLayout.tsx`:** Persistent `<Header />` (with official FC RGUKT Ongole crest `/fc-rgukt-ongole-logo.png`), animated route outlet (`PageTransition`), and persistent `<Footer />` with developer attribution.
- **`CaptainLayout.tsx`:** Isolated read-only portal shell for authenticated team captains displaying the official crest, captain team logo, and sign-out control.
- **`PageTransition.tsx`:** Uses `AnimatePresence mode="wait"` (`motion/react`) keyed by `location.pathname` around `useOutlet()` (`300ms` enter, `200ms` exit, `[0.22, 1, 0.36, 1]` easing, with `useReducedMotion()` fallback).
- **`Modal.tsx`:** Uses `ReactDOM.createPortal(..., document.body)` outside the animated route container for fixed positioning, backdrop clicks, Escape handling, and body scroll locking.
- **`TeamLogo.tsx`:** Renders dedicated franchise logos using `object-contain` with monogram initials fallback (never falls back to captain photos).
- **`PlayerPhotoField.tsx`:** Shared image picker/uploader supporting player and captain photos.
- **`PlayerDossierModal.tsx`:** Responsive player detail modal with full bid history and properly proportioned image framing.
- **`ResetAuctionDataModal.tsx`:** Two-step `RESET OSL` confirmation modal for complete auction wipes.
- **`ScrollToTop.tsx`:** Scrolls to `(0, 0)` on `PUSH`/`REPLACE` navigations while preserving scroll position on browser back/forward (`POP`).

---

## 2. Backend API Architecture

All API endpoints are implemented in pure Node.js HTTP handlers under `src/server/`:
- **`src/server/router.ts`:** Dispatches `/api/*` routes, parses JSON bodies (`1 MB` default; `8 MB` for base64 captain-photo / team-logo uploads), applies CORS headers, emits `Server-Timing` headers and structured `osl_api_timing` logs via `src/server/timing.ts`, and passes all error responses (`status >= 400`) through `sanitizeUserFacingError()` (`src/utils/errorMessages.ts`).
- **`src/server/auth.ts`:** Verifies Supabase JWTs and roles (`app_admin_users` / `app_captain_users`) with a bounded 20-second in-memory cache capped at JWT expiry.
- **Route Modules (`src/server/routes/`):**
  - `bootstrapRoutes.ts` — consolidated `GET /api/bootstrap` initial hydration endpoint (resolves active session once and fetches remaining sections in parallel).
  - `sessionRoutes.ts` — active session lookup, start/pause/resume/stop, stage transitions, setup settings (initial purse + pool price defaults), squad composition (session & setup), new session creation, and full data reset.
  - `playerRoutes.ts` — SQL-filtered session players, staging players (`scope=staging`), CRUD on `staging_players`, duplicate-name checks, and emergency staged-player reset.
  - `lotRoutes.ts` — draw next player, active lot, single-round-trip bid recording, **undo last bid**, mark sold/unsold, and lot history/unsold queues.
  - `teamRoutes.ts` — dynamic team CRUD (`GET`/`POST`/`PATCH`/`DELETE`/`restore`), purse balances view, squad members view with `session_teams` snapshot overlay, retained-player add/remove, and magic-byte-validated captain-photo / team-logo uploads.
  - `captainRoutes.ts` — admin-only captain account listing and provisioning (with orphaned Auth email reuse and active-team / admin conflict guards).
  - `poolRoutes.ts` — per-session pool base price and bid increment configurations.
- **Serving Modes:**
  - **Development:** `src/server/vitePlugin.ts` mounts `handleApiRequest` directly on Vite's dev server for `/api/*` requests.
  - **Standalone Server:** `server.ts` creates an `http.createServer` instance listening on `HOST:PORT` (default `0.0.0.0:3001`).
  - **Vercel Serverless:** `src/server/vercelHandler.ts` (bundled into `api/index.mjs` by `scripts/build-api.mjs`) serves all `/api/*` requests via `vercel.json` rewrites (`/api/(.*)` → `/api/index.mjs?__path=$1`), disabling Vercel's default `bodyParser` and restoring the `/api/*` pathname before delegating to `handleApiRequest`. `router.ts` also supports pre-parsed `req.body` fallbacks and automatically allows `VERCEL_URL` and `VERCEL_PROJECT_PRODUCTION_URL` origins when `CORS_ALLOWED_ORIGINS` is unset.

---

## 3. Frontend-to-Backend Communication

1. **Hydration:** `AuctionContext` fetches `GET /api/bootstrap` once after auth settles instead of issuing a multi-request waterfall, with targeted per-action sync after mutations.
2. **Write Operations:** All mutations send `Authorization: Bearer <access_token>` to `/api/*`. The backend verifies JWT and admin status (`verifyUserAuth`), executes operations via `getAuthenticatedServerSupabase(token)` so PostgreSQL RLS and `is_auction_admin()` enforce caller identity, and returns authoritative state (with client-side `perfMonitor.ts` tracking request durations).
3. **Storage Uploads:**
   - **Player photos:** Uploaded directly from the browser via `src/lib/storageService.ts` to `player-photos` (`players/<playerId>/<timestamp>-<rand>.<ext>`).
   - **Captain photos & team logos:** Uploaded via admin-protected backend routes (`/api/teams/:id/captain-photo`, `/api/teams/:id/logo`) with server-side magic-byte validation (`JPEG`/`PNG`/`WebP`, 5 MB max) into `player-photos`.

---

## 4. Key Architectural Decisions

1. **Staging vs. Session Player Isolation:** Auction Setup manages `public.staging_players`, while live/historical auctions operate on session-scoped `public.players` rows cloned with fresh UUIDs on session start.
2. **Immutable Session-Team Snapshots (`session_teams`):** Active and historical sessions read franchise identity (`team_name`, `short_code`, `captain_name`, `captain_role`, `captain_photo_path`, `logo_path`) strictly from `public.session_teams`. Editing, deleting, or recreating teams in Auction Setup only affects upcoming sessions, and uniqueness is scoped to active teams (`is_active = true`).
3. **Database-First Financial & Reserve Authority:** Critical state transitions (`osl_draw_next_player`, `osl_record_bid`, `osl_undo_last_bid`, `osl_mark_lot_sold`, `osl_mark_lot_unsold`, `osl_transition_stage`, `osl_stop_session`, `osl_reset_entire_auction_data`) run atomically inside PostgreSQL `SECURITY DEFINER` RPCs using the 8-argument phase-aware `osl_calculate_combined_reserve(...)` helper. Client-side `src/utils/purseProtection.ts` mirrors this logic for instant UI previews.
4. **Dynamic Team Card Layouts (`src/utils/teamCardLayout.ts`):** Auctioneer Controls adapt cleanly to dynamic franchise counts (exact `3 → 2+1`, `4 → 2+2`, `5 → 3+2`, `6 → 3+3` centered rows).
5. **Draft-Session Isolation:** When `activeSession.status === 'draft'`, `AuctionDashboard`, `LiveAuctionRoom`, and `AuctionHistoryUnsold` display standby views. `TeamsSquads` (`/teams`) remains accessible in draft state for pre-auction retained player management.
