# Backend API Reference

All backend routes are dispatched by `handleApiRequest` in `src/server/router.ts` under the `/api` prefix.

---

## 1. Conventions, Timing & Error Handling

- **Authentication:** Admin-protected routes require `Authorization: Bearer <supabase_access_token>`. Unauthenticated requests return `401`; authenticated non-admin users return `403`. Verified tokens are cached in memory for up to 20 seconds (never past JWT `exp`).
- **Validation:** Request bodies are validated with Zod; malformed JSON or invalid UUIDs/fields return `400`.
- **Timing Headers:** Every API response includes a `Server-Timing` header (`total`, `auth`, `db`) and emits a structured `osl_api_timing` JSON log line containing `totalMs`, `authMs`, `authCacheHit`, `dbMs`, and `bytes`.
- **Error Sanitization:** `sendResponse()` logs raw error strings on the server and passes every HTTP `>= 400` `{ error }` payload through `sanitizeUserFacingError()` (`src/utils/errorMessages.ts`) so raw PostgreSQL constraint or schema errors are never exposed to the client.

---

## 2. Health, Bootstrap & Session Endpoints

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | — | Returns `{ status: 'healthy', timestamp, service: 'OSL Auctioneer Backend API' }` |
| `GET` | `/api/bootstrap` | Optional (`Bearer` forwarded for staging) | — | Resolves active session once and fetches `balances`, `squads`, `activeLot`, `players`, `stagingPlayers`, `history`, unsold queues, `poolConfigs`, and `setupSettings` in parallel |
| `GET` | `/api/sessions/active` (alias `/api/auction/active-session`) | Public | — | Resolves latest `live`/`paused` session, else `draft`/`setup`, else latest created (`404` if none) |
| `POST` | `/api/sessions/new` | Admin | `{ title?, seasonLabel? }` | Calls `osl_create_and_start_session` (`201`) |
| `POST` | `/api/sessions/:id/start` | Admin | Path `id` (UUID) | Calls `osl_start_session` (`200`) |
| `POST` | `/api/sessions/:id/pause` | Admin | Path `id` (UUID) | Calls `osl_pause_session` (`200`) |
| `POST` | `/api/sessions/:id/resume` | Admin | Path `id` (UUID) | Calls `osl_resume_session` (`200`) |
| `POST` | `/api/sessions/:id/stop` | Admin | Path `id` (UUID) | Calls `osl_stop_session` (`200`) |
| `POST` | `/api/sessions/:id/transition` | Admin | `{ nextStage }` (`pool_a`, `pool_a_unsold`, `pool_b`, `pool_b_unsold`, `unsold_final`, `concluded`) | Calls `osl_transition_stage` (`200`) |
| `PATCH` | `/api/sessions/:id/squad-composition` | Admin | `{ minSquadSize, minPoolAPlayers, minPoolBPlayers, exactPoolAAllocation? }` | Validates feasibility and calls `osl_update_squad_composition` (`200`) |
| `POST` | `/api/sessions/reset-all` | Admin | — | Calls `osl_reset_entire_auction_data` and cleans `player-photos` Storage objects (`200`, or `500` if Storage cleanup is incomplete) |

---

## 3. Setup Settings & Pool Configuration

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/setup/settings` | Public | — | Returns global `initialPursePerTeam`, squad composition defaults, `exactPoolAAllocation`, and upcoming Pool A/B base price & increment defaults from `auction_setup_settings` |
| `PATCH` | `/api/setup/settings` | Admin | `{ initialPursePerTeam?, poolABasePrice?, poolAMinIncrement?, poolBBasePrice?, poolBMinIncrement? }` | Updates global `auction_setup_settings` (`200`) |
| `PATCH` | `/api/setup/squad-composition` | Admin | `{ minSquadSize, minPoolAPlayers, minPoolBPlayers, exactPoolAAllocation? }` | Calls `osl_save_setup_squad_composition` to persist upcoming session defaults (`200`) |
| `GET` | `/api/pool-configurations` | Public | `?sessionId=<UUID>` | Returns session pool base prices and bid increments |
| `PUT` | `/api/pool-configurations` | Admin | `{ sessionId, configurations: [{ poolName, basePrice, minBidIncrement }] }` | Upserts `pool_configurations` for the session |

---

## 4. Players & Staging Roster

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/players` | Optional (`Bearer` used when `scope=staging`) | `?sessionId=<UUID>&scope=staging\|session` | `scope=staging` reads `staging_players`; default reads SQL-filtered session-scoped `players` enriched with lot/squad status |
| `POST` | `/api/players` | Admin | `{ name, role, pool, roleDetail?, dept?, photoUrl?, photoPath?, notes? }` | Validates uniqueness across staged players, active team captains, and retained players (`409` on conflict); inserts into `staging_players` (`201`) |
| `PATCH` | `/api/players/:id` | Admin | Partial player fields | Validates name uniqueness (if `name` provided) and updates `staging_players` (`200`) |
| `DELETE` | `/api/players/:id` | Admin | Path `id` (UUID) | Deletes from `staging_players` (`200`) and returns `deletedPhotoPath` only if no historical `players` row references it |
| `POST` | `/api/players/emergency-reset` | Admin | — | Calls `osl_emergency_remove_staged_players`, returning `deletedCount`, `preservedProtectedCount`, and unreferenced `deletedPhotoPaths` |

---

## 5. Teams, Logos, Captain Photos & Retained Players

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/teams` | Public | `?includeInactive=true` | Lists active teams from `public.teams` (or all rows including deactivated when `includeInactive=true`) |
| `POST` | `/api/teams` | Admin | `{ name, captainName, captainRole, shortCode?, logoPath? }` | Calls `osl_create_team`, populating `session_teams` snapshot columns for draft/setup sessions (`201`) |
| `PATCH` | `/api/teams/:id` | Admin | `{ name, captainName, captainRole }` | Checks uniqueness against other active teams and `staging_players`, then calls `osl_update_team` (`200`) |
| `DELETE` | `/api/teams/:id` | Admin | `?sessionId=<UUID?>` | Calls `osl_remove_team` (`is_active = false`), preserving historical/active `session_teams` snapshots and logos still in use (`200`) |
| `POST` | `/api/teams/:id/restore` | Admin | `?sessionId=<UUID?>` | Calls `osl_restore_team` to reactivate a previously deactivated team (`200`) |
| `GET` | `/api/teams/balances` | Public | `?sessionId=<UUID>` | Queries `team_purse_balances` view (backed by `session_teams` snapshots) |
| `GET` | `/api/teams/squads` | Public | `?sessionId=<UUID>&teamId=<UUID?>` | Queries `team_squad_members` joined with `players`, `auction_lots`, `bids`, and `session_teams` snapshot overlay |
| `POST` | `/api/teams/:id/captain-photo` | Admin | Base64 image payload (max 8 MB JSON / 5 MB image) | Validates JPEG/PNG/WebP magic bytes, uploads to `player-photos`, calls `osl_update_team_captain_photo` |
| `POST` | `/api/teams/:id/logo` | Admin | Base64 image payload (max 8 MB JSON / 5 MB image) | Validates JPEG/PNG/WebP magic bytes, uploads to `player-photos`, calls `osl_update_team_logo` |
| `DELETE` | `/api/teams/:id/logo` | Admin | Path `id` (UUID) | Clears team `logo_path` and removes old Storage object if unreferenced by `session_teams` |
| `POST` | `/api/teams/:id/retained` | Admin | `{ sessionId, name, role, photoPath?, playerId? }` | Calls `osl_add_retained_player` (`201`) |
| `DELETE` | `/api/teams/:id/retained/:playerId` | Admin | `?sessionId=<UUID>` | Calls `osl_remove_retained_player` (`200`) |

---

## 6. Captain Account Administration

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/captains` | Admin | — | Lists active teams and their captain account provisioning status (never exposes passwords/secrets) |
| `POST` | `/api/admin/captains` | Admin | `{ teamId, email, password }` (min 8 chars) | Provisions or reuses a Supabase Auth captain account bound to `teamId` in `app_captain_users`; blocks admin emails and conflicts with other active teams |

---

## 7. Lots & Bidding

| Method | Path | Auth | Parameters / Body | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/lots/active` | Public | `?sessionId=<UUID>` | Returns the currently `active` lot with player and bid history |
| `GET` | `/api/lots/history` | Public | `?sessionId=<UUID>` | Returns settled lot history plus `poolAUnsoldQueue`, `poolBUnsoldQueue`, and `unsoldQueue` |
| `POST` | `/api/lots/draw` | Admin | `{ sessionId }` (or `?sessionId=<UUID>`) | Calls `osl_draw_next_player` and returns the drawn active lot |
| `POST` | `/api/lots/:id/bid` | Admin | `{ teamId, amount }` | Calls `osl_record_bid` (`≥ ₹1` manual increment above current bid, phase-aware combined reserve check, row-level lock) (`200`) |
| `POST` | `/api/lots/:id/undo-bid` | Admin | Path `id` (UUID) | Calls `osl_undo_last_bid` to atomically reverse only the most recent bid on an active lot (`200`) |
| `POST` | `/api/lots/:id/sold` | Admin | `{ winningTeamId, finalPrice }` | Calls `osl_mark_lot_sold` (`200`) |
| `POST` | `/api/lots/:id/unsold` | Admin | Path `id` (UUID) | Calls `osl_mark_lot_unsold` (`200`) |
