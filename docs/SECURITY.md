# Authentication & Security

---

## 1. Authentication Flow

1. **Sign-In:** Administrators sign in on `/login` (`LoginPage.tsx`) using Supabase Auth (`src/lib/supabaseClient.ts`).
2. **Session Storage:** Supabase Auth manages tokens in browser `localStorage` with automatic token refresh.
3. **Route Guarding:** All operational routes (`/`, `/live`, `/teams`, `/history`, `/setup`) are wrapped in `<ProtectedRoute requireAdmin={true}>` (`src/components/ProtectedRoute.tsx`), which blocks unauthenticated users (redirecting to `/login`) and non-admin users.

---

## 2. Authorization Boundaries

- **Admin Registry (`public.app_admin_users`):** A user is recognized as an administrator only when their `auth.users.id` exists in `public.app_admin_users` with role `'auction_admin'` or `'super_admin'` (checked by `is_auction_admin()` in PostgreSQL, `verifyAdminStatus()` in `src/lib/supabaseClient.ts`, and `verifyUserAuth()` in `src/server/auth.ts`).
- **Session Initialization & Transient Failures (`AuthContext.tsx` / `ProtectedRoute.tsx`):**
  - Concurrent startup verification calls for the same `userId` are deduplicated, and stale asynchronous results are dropped via request ID tracking.
  - Only verified positive authorization (`isAdmin` or `captainProfile`) is cached for reuse on `TOKEN_REFRESHED`; denials and transient RPC/network errors are never cached.
  - Transient RPC/database/network errors during verification transition to `status = 'error'` (recoverable **Retry Verification** screen in `ProtectedRoute.tsx`) rather than collapsing into `authenticated_non_admin` (`ADMINISTRATOR ACCESS DENIED`). Genuine unauthorized users remain blocked.
- **Server-Side API Enforcement:** Every mutating `/api/*` endpoint calls `verifyUserAuth(authHeader)`:
  - Missing/invalid JWT → `401 Unauthorized`
  - Valid JWT without `app_admin_users` membership → `403 Forbidden`
- **Database-Level Enforcement:**
  - All `SECURITY DEFINER` RPCs set `SET search_path = public, auth, pg_temp`, explicitly check `IF NOT is_auction_admin()`, and have `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`.
  - Backend mutations run with `getAuthenticatedServerSupabase(token)` so the caller's JWT context is preserved into PostgreSQL RLS and `auth.uid()` audit logging.

---

## 3. Supabase Storage Security (`player-photos`)

- **Bucket:** `player-photos` (Public read visibility, 5 MB limit, `image/jpeg`, `image/png`, `image/webp` validated client-side in `src/lib/storageService.ts` and enforced by Supabase bucket config).
- **Write Policies (`005_team_initial_purse_and_storage.sql`):** Upload, update, and delete policies on `storage.objects` require `is_auction_admin()`.
- **Reference Safety:** Deleting a staged player or running Emergency Reset only deletes Storage objects that are not referenced by any historical `public.players` row. Complete Reset (`POST /api/sessions/reset-all`) removes all `players/` objects and treats incomplete Storage deletion as an error (`500`).

---

## 4. Environment Variable Boundaries

- **Client-Exposed (`VITE_` prefix in `vite.config.ts`):**
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_ANON_KEY`
  - `VITE_API_BASE_URL` (optional)
- **Server-Only (NEVER prefix with `VITE_`):**
  - `SUPABASE_URL`, `SUPABASE_ANON_KEY` (server fallback)
  - `SUPABASE_SERVICE_ROLE_KEY` (optional; if set, used by `serverSupabase` in `src/server/db.ts` for server-side Storage cleanup and public reads)
  - `PORT`, `HOST`, `CORS_ORIGIN`

---

## 5. Audit Logging & Error Sanitization

- **Audit Trail (`public.audit_events`):** Lifecycle actions (`session_started`, `session_stopped`, `session_terminated`, `session_created_and_started`, `stage_transition`, `lot_drawn`, `lot_sold`, `lot_unsold`, `team_updated`, `retained_player_added`, `retained_player_removed`, `emergency_staged_players_removed`) record `actor_id` (`auth.uid()`) and structured `details`.
- **Immutability:** `trg_audit_events_immutable` prevents `UPDATE` and `DELETE` on `audit_events` for all normal operations, allowing deletion only inside `osl_reset_entire_auction_data()`.
- **Error Sanitization:** `sanitizeUserFacingError()` (`src/utils/errorMessages.ts`) prevents raw SQL constraints, table/column names, or schema-cache messages from reaching the browser UI.
