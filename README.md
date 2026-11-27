# OSL Auction Engine

Official live player auction management console for the **Ongole Soccer League (OSL)**. Built to run multi-team franchise football auctions with transactional purse solvency, session-isolated player rosters, pool-scoped unsold clearance rounds, and immutable audit logging.

---

## What OSL Solves

Running a live league auction requires strict financial accuracy, repeatable multi-session workflows, and zero-drift state between the auctioneer's console and team purse balances:

- **Transactional Integrity:** Every bid, lot draw, sale, unsold settlement, and retention allocation executes inside PostgreSQL `SECURITY DEFINER` stored procedures with row-level locking and purse solvency triggers.
- **Multi-Session Isolation:** Reusable setup rosters (`staging_players`) are cleanly separated from session-specific auction records (`players`), so editing or resetting upcoming rosters never corrupts historical auction logs, bids, or team ledgers.
- **Draft-State Safety:** Changes made in **Auction Setup** remain isolated until **Start Auction** is clicked; **Auction Dashboard**, **Live Auction Room**, **Teams & Squads**, and **History & Unsold** stay in a clean standby state during `draft` sessions.

---

## Core Capabilities

- **Auction Setup:** Configure 5 participating teams, captains, auto-derived team short codes, global initial purse per team (`₹1,00,000` default), Pool A / Pool B base prices, session name, and staged player roster with photo uploads.
- **Live Auction Room:** Random eligible lot draws, real-time bid increments, leading-team purse checks, **Mark Sold** / **Mark Unsold** confirmations, clickable **Recently Auctioned Players** dossiers, and **Stop Auction** (marking remaining unauctioned players as unsold).
- **Pool & Unsold Lifecycle:** Enforced progression through `Pool A` → `Pool A Unsold` → `Pool B` → `Pool B Unsold` → `Concluded`.
- **Teams & Squads:** Real-time franchise purse summaries (`Start Purse`, `Total Spent`, `Remaining Purse`, `Squad Size`), captain & acquired player rosters, **Add / Remove Retained Player** (`₹0` purse impact), and full **Player Dossier Modal** with bid history.
- **History & Unsold Records:** Searchable, filterable ledger of all settled sold/unsold lots with dynamic franchise summaries.
- **Fresh Auction Day Reset:** Admin-verified complete data wipe (`RESET OSL` confirmation) on the Auction Dashboard that clears all auction/session/player/ledger data and Storage photos while preserving administrator accounts and database infrastructure.

---

## Technology Stack

- **Frontend:** React 18, TypeScript 5.6, Vite 6, React Router DOM 6, Motion (`motion/react`), Tailwind CSS 3
- **Backend API:** Custom Node.js HTTP router (`src/server/router.ts`), served via Vite dev middleware (`src/server/vitePlugin.ts`) or standalone `server.ts`, with Zod 4 request validation
- **Database, Auth & Storage:** Supabase (PostgreSQL 15+, Supabase Auth, Row Level Security, and `player-photos` Storage bucket)

---

## Project Structure

```text
OSL/
├── database/
│   ├── osl_schema.sql                 # Base schema, views, triggers, RLS, and core RPCs
│   └── migrations/                    # Sequential incremental SQL migrations (001–015)
├── docs/                              # Technical, operational, and user documentation
├── src/
│   ├── components/                    # Shared UI (Header, Footer, Modal, PageTransition, etc.)
│   ├── context/                       # AuthContext & AuctionContext
│   ├── lib/                           # Frontend API & Supabase Storage clients
│   ├── screens/                       # Dashboard, Live Auction, Teams, History, Setup, Login
│   ├── server/                        # Node HTTP API router, auth, DB client, and route handlers
│   ├── types/                         # Auth and PostgreSQL TypeScript definitions
│   └── utils/                         # Position helpers & DB error sanitization
├── server.ts                          # Standalone Node HTTP API server entrypoint
├── vite.config.ts                     # Vite + OSL API dev plugin configuration
├── .env.example                       # Environment variable template
└── package.json                       # Scripts and dependencies
```

---

## Prerequisites

- **Node.js** 20+ (Node 22/24 supported) and **npm**
- A **Supabase** project with:
  - Base schema (`database/osl_schema.sql`) and migrations `001`–`015` applied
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
   > Never place `SUPABASE_SERVICE_ROLE_KEY` in any `VITE_*` variable. See [docs/SECURITY.md](docs/SECURITY.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for optional server-only environment variables (`SUPABASE_SERVICE_ROLE_KEY`, `PORT`, `HOST`, `CORS_ORIGIN`).

3. **Set up the database:**
   Execute `database/osl_schema.sql` followed by `database/migrations/001_*.sql` through `015_*.sql` in numerical order in the Supabase SQL Editor. See [docs/MIGRATIONS.md](docs/MIGRATIONS.md).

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
| `npm run build` | Runs `tsc && vite build` to produce the production bundle in `dist/` |
| `npm run preview` | Serves the built `dist/` bundle locally |

---

## Deployment Overview

OSL builds to a static SPA (`dist/`) paired with the Node.js API server (`server.ts` / `src/server/router.ts`). In production, deploy the static bundle behind a host/reverse proxy that routes `/api/*` requests to the Node API server, and apply all SQL migrations (`001`–`015`) to Supabase beforehand. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for full details.

---

## Documentation

- [Documentation Index](docs/README.md)
- [Architecture Overview](docs/ARCHITECTURE.md)
- [Database Schema & Design](docs/DATABASE.md)
- [Database Migrations (001–015)](docs/MIGRATIONS.md)
- [Backend API Reference](docs/API_REFERENCE.md)
- [Authentication & Security](docs/SECURITY.md)
- [Development Guide](docs/DEVELOPMENT.md)
- [Deployment & Operations](docs/DEPLOYMENT.md)
- [Operator User Guide](docs/USER_GUIDE.md)

---

**Built by Revan Kumar Goud Bommagoni**
