# Architecture Overview

OSL Auction Engine is a **Vite + React + TypeScript** single-page application paired with a **custom Node.js HTTP API** (`src/server/router.ts`) and backed by **Supabase** (PostgreSQL, Auth, and Storage).

---

## 1. Frontend Architecture & Routing

The frontend entry point (`src/main.tsx` → `src/App.tsx`) wraps the application in:
1. `AuthProvider` (`src/context/AuthContext.tsx`) — manages Supabase Auth session state and administrator verification.
2. `AuctionProvider` (`src/context/AuctionContext.tsx`) — manages hydrated auction state (`teams`, `players`, `stagingPlayers`, `activeSession`, `activeLot`, `poolConfigs`, `poolAUnsoldQueue`, `poolBUnsoldQueue`, `setupInitialPurse`) and exposes mutation actions.
3. `BrowserRouter` (`react-router-dom`) + `ScrollToTop` (`src/components/ScrollToTop.tsx`).

### Route Map
| Path | Component | Access |
| :--- | :--- | :--- |
| `/login` | `LoginPage` | Public |
| `/` | `AuctionDashboard` | Admin (`ProtectedRoute` + `AuthenticatedLayout`) |
| `/live` | `LiveAuctionRoom` | Admin (`ProtectedRoute` + `AuthenticatedLayout`) |
| `/teams` | `TeamsSquads` | Admin (`ProtectedRoute` + `AuthenticatedLayout`) |
| `/history` | `AuctionHistoryUnsold` | Admin (`ProtectedRoute` + `AuthenticatedLayout`) |
| `/setup` | `AuctionSetup` | Admin (`ProtectedRoute` + `AuthenticatedLayout`) |
| `*` | Redirect to `/` | Fallback |

### Layout, Transitions & Modals
- **`AuthenticatedLayout.tsx`:** Renders the persistent `<Header />`, animated route outlet, and persistent `<Footer />` (which displays the developer attribution).
- **`PageTransition.tsx`:** Uses `AnimatePresence mode="wait"` (`motion/react`) keyed by `location.pathname` around `useOutlet()` (`300ms` enter, `200ms` exit, `[0.22, 1, 0.36, 1]` easing, with `useReducedMotion()` fallback). `Header`, `Footer`, `AuthProvider`, and `AuctionProvider` stay mounted across route changes.
- **`Modal.tsx`:** Uses `ReactDOM.createPortal(..., document.body)` outside the animated route container so fixed positioning, backdrop clicks, Escape handling, and body scroll locking are unaffected by route transitions.
- **`ScrollToTop.tsx`:** Scrolls to `(0, 0)` on `PUSH`/`REPLACE` navigations while preserving native scroll position on browser back/forward (`POP`).

---

## 2. Backend API Architecture

All API endpoints are implemented in pure Node.js HTTP handlers under `src/server/`:
- **`src/server/router.ts`:** Dispatches `/api/*` routes, parses JSON bodies (`1 MB` limit), applies CORS headers, verifies auth/parameters via route handlers, and passes all error responses (`status >= 400`) through `sanitizeUserFacingError()` (`src/utils/errorMessages.ts`).
- **Route Modules (`src/server/routes/`):**
  - `sessionRoutes.ts` — active session lookup, start/pause/resume/stop, stage transitions, setup settings, new session creation, and full data reset.
  - `playerRoutes.ts` — session players, staging players (`scope=staging`), CRUD on `staging_players`, duplicate-name checks, and emergency staged-player reset.
  - `lotRoutes.ts` — draw next player, active lot, bid recording, mark sold/unsold, and lot history/unsold queues.
  - `teamRoutes.ts` — teams list, purse balances view, squad members view, team updates, and retained-player add/remove.
  - `poolRoutes.ts` — pool base price and bid increment configurations.
- **Serving Modes:**
  - **Development:** `src/server/vitePlugin.ts` mounts `handleApiRequest` directly on Vite's dev server for `/api/*` requests.
  - **Standalone Server:** `server.ts` creates an `http.createServer` instance listening on `HOST:PORT` (default `0.0.0.0:3001`).
  - **Vercel Serverless:** `src/server/vercelHandler.ts` (bundled into `api/index.mjs` by `scripts/build-api.mjs`) serves all `/api/*` requests via `vercel.json` rewrites (`/api/(.*)` → `/api/index.mjs?__path=$1`), disabling Vercel's default `bodyParser` and restoring the `/api/*` pathname before delegating to `handleApiRequest`. `router.ts` also supports pre-parsed `req.body` fallbacks and automatically allows `VERCEL_URL` and `VERCEL_PROJECT_PRODUCTION_URL` origins when `CORS_ALLOWED_ORIGINS` is unset.

---

## 3. Frontend-to-Backend Communication

1. **Read Operations:** `teamService.ts` and `auctionService.ts` fetch `/api/*` endpoints (attaching the caller's Supabase `Bearer` JWT when required, e.g., `GET /api/players?scope=staging`).
2. **Write Operations:** All mutations send `Authorization: Bearer <access_token>` to `/api/*`. The backend verifies the JWT and admin status (`verifyUserAuth`), executes operations using an authenticated Supabase client (`getAuthenticatedServerSupabase(token)`) so PostgreSQL RLS and `is_auction_admin()` enforce caller identity, and `AuctionContext` calls `loadDatabaseData(true)` to re-hydrate authoritative state from PostgreSQL.
3. **Storage Uploads:** Player photographs are uploaded directly from the browser via `src/lib/storageService.ts` to the `player-photos` bucket (`players/<playerId>/<timestamp>-<rand>.<ext>`), subject to Supabase Storage admin policies, and only the Storage `photo_path` is persisted in PostgreSQL.

---

## 4. Key Architectural Decisions

1. **Staging vs. Session Player Isolation:** Auction Setup manages `public.staging_players`, while live/historical auctions operate on session-scoped `public.players` rows cloned with fresh UUIDs on session start. This allows deleting or resetting staged players without affecting historical bids, lots, squads, or ledgers.
2. **Database-First Financial & State Authority:** Critical state transitions (`osl_draw_next_player`, `osl_record_bid`, `osl_mark_lot_sold`, `osl_mark_lot_unsold`, `osl_transition_stage`, `osl_stop_session`, `osl_reset_entire_auction_data`) run atomically inside PostgreSQL `SECURITY DEFINER` RPCs rather than multi-step client-side queries.
3. **Draft-Session Isolation:** When `activeSession.status === 'draft'`, `AuctionDashboard`, `LiveAuctionRoom`, and `AuctionHistoryUnsold` display standby views so pre-auction configuration never leaks as live bidding data until **Start Auction** is clicked. `TeamsSquads` (`/teams`) remains accessible in draft state so administrators can manage retained players prior to starting the live auction.
