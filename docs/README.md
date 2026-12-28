# OSL Documentation Index

Welcome to the documentation for **OSL Auctioneer** (Ongole Soccer League).

## Core Technical Documentation

- **[Architecture Overview](ARCHITECTURE.md)** — Frontend routing, role-aware layouts, state management, Node HTTP API middleware, `Server-Timing` instrumentation, and Supabase integration.
- **[Database Schema & Design](DATABASE.md)** — Tables, relationships, `session_teams` snapshot isolation, `app_captain_users`, `staging_players` vs `players`, views, triggers, RPCs, indexes, and RLS.
- **[Database Migrations](MIGRATIONS.md)** — Detailed breakdown of `osl_schema.sql` and migrations `001`–`027`, execution order, and safe authoring guidelines.
- **[API Reference](API_REFERENCE.md)** — Complete `/api/*` endpoint inventory, auth requirements, parameters, responses, `Server-Timing`, and error sanitization.
- **[Authentication & Security](SECURITY.md)** — Admin & Captain Supabase Auth flows, transient verification error handling, `SECURITY DEFINER` safeguards, magic-byte upload validation, Storage policies, and environment boundaries.
- **[Development Guide](DEVELOPMENT.md)** — Local environment setup, unit test suite, build/validation commands, and branch workflow.
- **[Deployment & Operations](DEPLOYMENT.md)** — Vercel & self-hosted production architecture, Supabase provisioning, migration rollout (`001`–`027`), and backup/recovery considerations.

## Operator Documentation

- **[Operator User Guide](USER_GUIDE.md)** — Step-by-step guide for running an auction day in OSL Auctioneer: dynamic team setup, captain credentials, squad composition reserves, live bidding, undo bid, unsold rounds, retained players, stopping an auction, and complete data reset.

## Engineering Notes & Design Records

- **[Requirements](Requirements.md)** — Feature and performance requirements across recent upgrades.
- **[Design](Design.md)** — Architecture and UX design specifications.
- **[Tasks](Tasks.md)** & **[Task Status](task_status.md)** — Delivery breakdown and verification tracking.
- **[Context](Context.md)** — Engineering context snapshots for major workstreams.
- **[Feature Implementation Notes](engineering-notes/feature-implementation-notes.md)** — Detailed implementation notes for pre-auction, performance, and snapshot isolation upgrades.
- **[Performance Audit](engineering-notes/performance-audit.md)**, **[Optimization Results](engineering-notes/performance-optimization-results.md)** & **[Final Performance Review](engineering-notes/final-performance-review.md)** — Live auction request-flow profiling and optimization records.
