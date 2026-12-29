# OSL Auctioneer

Official live player auction management platform for the **Ongole Soccer League (OSL)** (**FC RGUKT Ongole**). Built to run multi-team franchise football auctions with transactional purse solvency, immutable session-team snapshots, phase-aware squad composition reserves, a dedicated captain portal, and append-only audit logging.

---

## What OSL Auctioneer Solves

Running a live league auction requires strict financial accuracy, repeatable multi-session workflows, and zero-drift state between the auctioneer's console and team purse balances:

- **Transactional Integrity:** Every bid, undo-bid, lot draw, sale, unsold settlement, and retention allocation executes inside PostgreSQL `SECURITY DEFINER` stored procedures with row-level locking (`FOR UPDATE`) and purse solvency triggers.
- **Session & Snapshot Isolation:** Reusable setup rosters (`staging_players`) and active setup teams (`public.teams`) are cleanly isolated from session-specific records (`players`, `session_teams` immutable snapshots). Modifying or deleting teams/players for an upcoming auction never corrupts active or historical sessions.
- **Phase-Aware Squad Reserves:** Configurable minimum squad size, Pool A / Pool B minimums, and optional **Exact Pool A Allocation** enforce combined Pool A + Pool B reserve protection that dynamically releases reserves as the auction advances (`pool_a` → `pool_a_unsold` → `pool_b` → `pool_b_unsold` → `concluded`).
- **Role-Based Portals:** Administrators run the full auction console; team captains authenticate into an isolated read-only **Captain Portal** (`/teams`) displaying their franchise roster and purse telemetry.

---

## Core Capabilities

- **Auction Setup (`/setup`):** Dynamic team management (add, edit, remove, restore, dedicated **Team Logo** & **Captain Photo** uploads, active-only name/short-code uniqueness), captain login account provisioning, global initial purse per team (`₹1,00,000` default), Pool A (`₹500` default increment) & Pool B (`₹200` default increment) base prices, squad composition constraints with Exact Pool A toggle, session naming, and staged player roster management with photo uploads.
- **Live Auction Room (`/live`):** Random eligible lot draws, unified bid card with highest-bidder `TeamLogo`, quick-bid buttons (**Pool A:** `+₹500` / `+₹1,000`; **Pool B:** `+₹200` / `+₹500`), manual bid entry accepting any increment ≥ `₹1` above current bid, **Undo Last Bid**, dynamic responsive team card grid (exact 3/4/5/6-team layouts), **Mark Sold** / **Mark Unsold** confirmation modals, clean distraction-free live UI (no toast popups during live bidding), **Recently Auctioned Players** dossiers, **Stop Auction**, and full-screen **`AUCTION COMPLETED`** view.
- **Pool & Unsold Lifecycle:** Enforced progression through `Pool A` → `Pool A Unsold` → `Pool B` → `Pool B Unsold` → `Concluded`.
- **Teams & Squads (`/teams`):** Real-time franchise purse summaries (`Start Purse`, `Total Spent`, `Remaining Purse`, `Squad Size`), captain & acquired player rosters, **Add / Remove Retained Player** (`₹0` purse impact), properly sized **Player Dossier Modal** with bid history, and isolated `CaptainLayout` for captain accounts.
- **History & Unsold Records (`/history`):** Searchable, filterable ledger of all settled sold/unsold lots with dynamic franchise summaries and team logos.
- **Fresh Auction Day Reset:** Admin-verified complete data wipe (`RESET OSL` confirmation) on the Auction Dashboard that clears all auction/session/player/ledger/audit data and Storage photos while preserving administrator accounts and database infrastructure.
- **Performance & Observability:** Consolidated `GET /api/bootstrap` hydration, single-round-trip lot mutations, 20-second bounded server auth cache, composite database indexes (Migration `022`), `Server-Timing` response headers, and `AuthContext` startup gating.
- **Application-Wide Toast Notifications:** Global `ToastProvider` (`src/context/ToastContext.tsx`) providing feedback on Dashboard, Setup, and Teams & Squads while intentionally omitted from the Live Auction Room.

---

## Technology Stack

- **Frontend:** React 18, TypeScript 5.6, Vite 6, React Router DOM 6, Motion (`motion/react`), Tailwind CSS 3
- **Backend API:** Custom Node.js HTTP router (`src/server/router.ts`), served via Vite dev middleware (`src/server/vitePlugin.ts`), standalone `server.ts`, or bundled Vercel serverless handler (`api/index.mjs`), with Zod 4 request validation
- **Database, Auth & Storage:** Supabase (PostgreSQL 15+, Supabase Auth, Row Level Security, and `player-photos` Storage bucket)
- **Testing:** Built-in Node.js test runner (`node --experimental-strip-types --test tests/*.test.ts`)

---

## Project Structure

```text
OSL/
├── api/
│   └── index.mjs                      # Bundled Vercel serverless API entrypoint
├── database/
│   ├── osl_schema.sql                 # Base schema, views, triggers, RLS, and core RPCs
│   └── migrations/                    # Sequential incremental SQL migrations (001–027)
├── docs/                              # Technical, operational, engineering, and user docs
├── public/
│   ├── fc-rgukt-ongole-logo.png       # Official FC RGUKT Ongole circular crest
│   └── favicon.png                    # Application favicon
├── scripts/
│   └── build-api.mjs                  # esbuild bundler for api/index.mjs
├── src/
│   ├── components/                    # Shared UI (Header, Footer, CaptainLayout, TeamLogo, etc.)
│   ├── context/                       # AuthContext, AuctionContext, ToastContext
│   ├── lib/                           # Frontend API, auth & Supabase Storage clients
│   ├── screens/                       # Dashboard, Live Auction, Teams, History, Setup, Login
│   ├── server/                        # Node HTTP API router, auth cache, timing, DB & routes
│   ├── types/                         # Auth and PostgreSQL TypeScript definitions
│   └── utils/                         # Purse protection, card layout, perfMonitor, error utils
├── tests/                             # Node.js unit & contract test suite (60 tests)
├── server.ts                          # Standalone Node HTTP API server entrypoint
├── vercel.json                        # Vercel rewrites & Cache-Control configuration
├── vite.config.ts                     # Vite + OSL API dev plugin configuration
├── .env.example                       # Environment variable template
└── package.json                       # Scripts and dependencies
```

---

## Prerequisites

- **Node.js** 20+ (Node 22/24 supported) and **npm**
- A **Supabase** project with:
  - Base schema (`database/osl_schema.sql`) and migrations `001`–`027` applied
  - At least one admin user registered in `auth.users` and `public.app_admin_users`
  - Public Storage bucket `player-photos` (5 MB max, `image/jpeg`, `image/png`, `image/webp`)

---

## Local Development Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and set your Supabase credentials:
   ```env
   VITE_SUPABASE_URL=https://your-project-id.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```
   > Never place `SUPABASE_SERVICE_ROLE_KEY` in any `VITE_*` variable. See [docs/SECURITY.md](docs/SECURITY.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for optional server-only environment variables (`SUPABASE_SERVICE_ROLE_KEY`, `PORT`, `HOST`, `CORS_ALLOWED_ORIGINS`).

3. **Set up the database:**
   Execute `database/osl_schema.sql` followed by `database/migrations/001_*.sql` through `027_*.sql` in numerical order in the Supabase SQL Editor. See [docs/MIGRATIONS.md](docs/MIGRATIONS.md).

4. **Start the development server:**
   ```bash
   npm run dev
   ```
   Vite runs on `http://localhost:5173` with `/api/*` handled automatically by `oslApiPlugin`.

---

## Build & Validation Commands

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Starts Vite dev server with integrated `/api/*` backend middleware |
| `npx tsc --noEmit` | Runs strict TypeScript typechecking without emitting files |
| `npm run build` | Runs `tsc && vite build && node scripts/build-api.mjs` (`dist/` + `api/index.mjs`) |
| `npm run preview` | Serves the built `dist/` bundle locally |
| `node --experimental-strip-types --test tests/*.test.ts` | Runs the 60-test Node.js unit & contract test suite |

---

## Deployment Overview

OSL Auctioneer builds to a static SPA (`dist/`) paired with a Node.js API server (`server.ts` / `src/server/router.ts`) or unified Vercel serverless function (`api/index.mjs`). Apply all SQL migrations (`001`–`027`) to Supabase before deploying updates. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for full details.

---

## Documentation

- [Documentation Index](docs/README.md)
- [Architecture Overview](docs/ARCHITECTURE.md)
- [Database Schema & Design](docs/DATABASE.md)
- [Database Migrations (001–027)](docs/MIGRATIONS.md)
- [Backend API Reference](docs/API_REFERENCE.md)
- [Authentication & Security](docs/SECURITY.md)
- [Development Guide](docs/DEVELOPMENT.md)
- [Deployment & Operations](docs/DEPLOYMENT.md)
- [Operator User Guide](docs/USER_GUIDE.md)

---

## Adaptability & Potential Use Cases

OSL Auctioneer was originally developed for Ongole Soccer League player auctions, but its underlying architecture can serve as a foundation for other auction-based workflows.

With relatively minor code modifications and configuration adjustments, depending on requirements, it may be adapted for:

- Sports league and player auctions.
- Team formation and player allocation.
- Equipment and asset auctions.
- Other organized bidding and auction management workflows.

Such adaptations may involve changes to auction rules, bidding increments, participant management, item categories, and workflow-specific business logic.

> **Note:** OSL Auctioneer currently implements the requirements of OSL and is not a ready-to-deploy generic auction platform. Other use cases require appropriate modifications and testing.

---

## License & Third-Party Assets

The source code of this project is licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Revan Kumar Goud Bommagoni`).

The MIT License does **not** automatically cover third-party materials, institutional branding, trademarks, or external assets whose rights are held by their respective owners. In particular:

- `public/fc-rgukt-ongole-logo.png` and `public/favicon.png` (FC RGUKT Ongole branding and crest assets).
- Third-party image URLs referenced by seed data (for example, external URLs in `database/migrations/003_seed_initial_data.sql`).

These assets remain subject to their respective ownership and licensing terms.

---

**Built by Revan Kumar Goud Bommagoni**
