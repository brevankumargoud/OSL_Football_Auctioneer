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
   - `SUPABASE_SERVICE_ROLE_KEY` (recommended for server-side Storage cleanup during full reset)
   - `PORT` (standalone server port, default `3001`)
   - `HOST` (standalone server host, default `0.0.0.0`)
   - `CORS_ORIGIN` (comma-separated allowed origins when serving API separately)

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

## 3. Build & Validation

| Check | Command |
| :--- | :--- |
| TypeScript check | `npx tsc --noEmit` |
| Production build | `npm run build` (`tsc && vite build && node scripts/build-api.mjs`) |
| Preview built bundle | `npm run preview` |
| Git whitespace/conflict check | `git diff --check` |

> **Note:** This repository does not currently include an automated test runner (such as Jest, Vitest, or Playwright). Validation relies on strict TypeScript compilation, Vite production builds, API auth smoke checks, and manual browser/Supabase verification.

---

## 4. Git & Database Workflow

- Work on feature/development branches (currently `dev`) and keep commits scoped by layer (migrations, backend, services/types, UI, cleanup/docs).
- Never commit `.env` or `dist/` (both are excluded in `.gitignore`).
- When schema or RPC changes are needed, add a new numbered migration in `database/migrations/` (`016_*.sql`, etc.) rather than editing previously applied migrations.
