# Development Guide

---

## 1. Local Environment Setup

1. Ensure **Node.js 20+** and **npm** are installed.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and configure:
   ```env
   VITE_SUPABASE_URL=https://your-project-id.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```
   Optional server-only variables (read by `src/server/db.ts`, `src/server/router.ts`, `server.ts`):
   - `SUPABASE_SERVICE_ROLE_KEY` (recommended/required for captain account provisioning and server-side Storage cleanup)
   - `PORT` (standalone server port, default `3001`)
   - `HOST` (standalone server host, default `0.0.0.0`)
   - `CORS_ALLOWED_ORIGINS` (comma-separated allowed origins when serving API separately)

---

## 2. Running Locally

- **Standard Development (Vite + integrated `/api/*` plugin):**
  ```bash
  npm run dev
  ```
  Serves the React app and `/api/*` routes together on `http://localhost:5173`.
- **Standalone Backend Server (`server.ts`):**
  For running the Node HTTP API server independently on `PORT` (default `3001`), set `VITE_API_BASE_URL` if needed or proxy `/api/*` to it.

---

## 3. Build, Test & Validation

| Check | Command |
| :--- | :--- |
| TypeScript check | `npx tsc --noEmit` |
| Unit & contract tests (60 tests) | `node --experimental-strip-types --test tests/*.test.ts` |
| Production build | `npm run build` (`tsc && vite build && node scripts/build-api.mjs`) |
| Preview built bundle | `npm run preview` |
| Git whitespace/conflict check | `git diff --check` |

### Test Suite Coverage (`tests/`)
- `adminAuthorization.test.ts` — Admin role hierarchy (`auction_admin` / `super_admin`) & auth header rejection
- `adminAuthSessionLifecycle.test.ts` — Startup verification, deduplication, stale response dropping, transient error recovery
- `captainAuthAndPhotos.test.ts` — Captain photo magic-byte validation, admin write guards, duplicate email & re-provisioning rules
- `manualBidIncrement.test.ts` — Migration `025` (`₹1` manual increment), Migration `027` (Pool B `+200`/`+500`), live toast removal
- `performanceOptimizations.test.ts` — `Server-Timing`, auth cache TTL capping, `GET /api/bootstrap`, lot auth guards
- `purseProtection.test.ts` — Combined Pool A + Pool B reserves, exact Pool A allocation, phase-aware lifecycle
- `sessionSnapshotIsolation.test.ts` — `session_teams` snapshot isolation, `upcomingTeams`, highest-bidder logo
- `teamCreationValidationAndUniqueness.test.ts` — `createTeamSchema`, Migration `026` snapshot columns, active-only uniqueness
- `teamLogosAndDynamicTeams.test.ts` — Dynamic team card layouts (`3`/`4`/`5`/`6`), responsive grid, logo magic-byte validation

---

## 4. Git & Database Workflow

- Work on feature/development branches (currently `dev`) and keep commits scoped by layer (migrations, backend, services/types, UI, cleanup/docs).
- Never commit `.env` or `dist/` (both are excluded in `.gitignore`).
- When schema or RPC changes are needed, add a new numbered migration in `database/migrations/` (`028_*.sql`, etc.) rather than editing previously applied migrations.
