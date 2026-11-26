# Backend API Reference

All backend routes are dispatched by `handleApiRequest` in `src/server/router.ts` under the `/api` prefix.

---

## 1. Conventions & Error Handling

- **Authentication:** Admin-protected routes require `Authorization: Bearer <supabase_access_token>`. Unauthenticated requests return `401`; authenticated non-admin users return `403`.
- **Validation:** Request bodies are validated with Zod; malformed JSON or invalid UUIDs/fields return `400`.
- **Error Sanitization:** `sendResponse()` in `src/server/router.ts` logs raw error strings on the server and passes every HTTP `>= 400` `{ error }` payload through `sanitizeUserFacingError()` (`src/utils/errorMessages.ts`) so raw PostgreSQL constraint or schema errors are never exposed to the client.

---

## 2. Health & Session Endpoints

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | — | Returns `{ status: 'healthy', timestamp, service }` |
| `GET` | `/api/sessions/active` (alias `/api/auction/active-session`) | Public | — | Resolves latest `live`/`paused` session, else `draft`/`setup`, else latest created (`404` if none) |
| `POST` | `/api/sessions/new` | Admin | `{ title?, seasonLabel? }` | Calls `osl_create_and_start_session` (`201`) |
| `POST` | `/api/sessions/:id/start` | Admin | Path `id` (UUID) | Calls `osl_start_session` (`200`) |
| `POST` | `/api/sessions/:id/pause` | Admin | Path `id` (UUID) | Calls `osl_pause_session` (`200`) |
| `POST` | `/api/sessions/:id/resume` | Admin | Path `id` (UUID) | Calls `osl_resume_session` (`200`) |
| `POST` | `/api/sessions/:id/stop` | Admin | Path `id` (UUID) | Calls `osl_stop_session` (`200`) |
| `POST` | `/api/sessions/:id/transition` | Admin | `{ nextStage }` (`pool_a`, `pool_a_unsold`, `pool_b`, `pool_b_unsold`, `unsold_final`, `concluded`) | Calls `osl_transition_stage` (`200`) |
| `POST` | `/api/sessions/reset-all` | Admin | — | Calls `osl_reset_entire_auction_data` and cleans `player-photos` Storage objects (`200`, or `500` if Storage cleanup is incomplete) |

---

## 3. Setup Settings & Pool Configuration

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/setup/settings` | Public | — | Returns `{ initialPursePerTeam }` from `auction_setup_settings` |
| `PATCH` | `/api/setup/settings` | Admin | `{ initialPursePerTeam }` (> 0) | Updates global `auction_setup_settings` (`200`) |
| `GET` | `/api/pool-configurations` | Public | `?sessionId=<UUID>` | Returns session pool base prices and bid increments |
| `PUT` | `/api/pool-configurations` | Admin | `{ sessionId, configurations: [{ poolName, basePrice, minBidIncrement }] }` | Upserts `pool_configurations` for the session |

---

## 4. Players & Staging Roster

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/players` | Optional (`Bearer` used when `scope=staging`) | `?sessionId=<UUID>&scope=staging\|session` | `scope=staging` reads `staging_players`; default reads session-scoped `players` enriched with lot/squad status |
| `POST` | `/api/players` | Admin | `{ name, role, pool, roleDetail?, dept?, photoUrl?, photoPath?, notes? }` | Validates uniqueness across staged players, team captains, and retained players (`409` on conflict); inserts into `staging_players` (`201`) |
| `PATCH` | `/api/players/:id` | Admin | Partial player fields | Validates name uniqueness (if `name` provided) and updates `staging_players` (`200`) |
| `DELETE` | `/api/players/:id` | Admin | Path `id` (UUID) | Deletes from `staging_players` (`200`) and returns `deletedPhotoPath` only if no historical `players` row references it |
| `POST` | `/api/players/emergency-reset` | Admin | — | Calls `osl_emergency_remove_staged_players`, returning `deletedCount`, `preservedProtectedCount`, and unreferenced `deletedPhotoPaths` |

---

## 5. Teams, Squads & Retained Players

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/teams` | Public | — | Lists all rows from `public.teams` |
| `GET` | `/api/teams/balances` | Public | `?sessionId=<UUID>` | Queries `team_purse_balances` view for the session |
| `GET` | `/api/teams/squads` | Public | `?sessionId=<UUID>&teamId=<UUID?>` | Queries `team_squad_members` joined with `players`, `auction_lots`, and `bids` |
| `PATCH` | `/api/teams/:id` | Admin | `{ name, captainName, captainRole }` | Checks captain uniqueness against other teams and `staging_players`, then calls `osl_update_team` (`200`) |
| `POST` | `/api/teams/:id/retained` | Admin | `{ sessionId, name, role, photoPath?, playerId? }` | Calls `osl_add_retained_player` (`201`) |
| `DELETE` | `/api/teams/:id/retained/:playerId` | Admin | `?sessionId=<UUID>` | Calls `osl_remove_retained_player` (`200`) |

---

## 6. Lots & Bidding

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/lots/active` | Public | `?sessionId=<UUID>` | Returns the currently `active` lot with player and bid history |
| `GET` | `/api/lots/history` | Public | `?sessionId=<UUID>` | Returns settled lot history plus `poolAUnsoldQueue`, `poolBUnsoldQueue`, and `unsoldQueue` |
| `POST` | `/api/lots/draw` | Admin | `{ sessionId }` (or `?sessionId=<UUID>`) | Calls `osl_draw_next_player` and returns the drawn active lot |
| `POST` | `/api/lots/:id/bid` | Admin | `{ teamId, amount }` | Calls `osl_record_bid` (`200`) |
| `POST` | `/api/lots/:id/sold` | Admin | `{ winningTeamId, finalPrice }` | Calls `osl_mark_lot_sold` (`200`) |
| `POST` | `/api/lots/:id/unsold` | Admin | Path `id` (UUID) | Calls `osl_mark_lot_unsold` (`200`) |
