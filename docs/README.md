# OSL Documentation Index

Welcome to the documentation for the **OSL Auction Engine**.

## Technical Documentation

- **[Architecture Overview](ARCHITECTURE.md)** — Frontend routing, transitions, state management, Node HTTP API middleware, and Supabase integration.
- **[Database Schema & Design](DATABASE.md)** — Tables, relationships, session isolation (`staging_players` vs `players`), views, triggers, RPCs, and RLS.
- **[Database Migrations](MIGRATIONS.md)** — Detailed breakdown of `osl_schema.sql` and migrations `001`–`015`, execution order, and safe authoring guidelines.
- **[API Reference](API_REFERENCE.md)** — Complete `/api/*` endpoint inventory, auth requirements, parameters, responses, and error sanitization.
- **[Authentication & Security](SECURITY.md)** — Supabase Auth flow, `app_admin_users`, `SECURITY DEFINER` safeguards, Storage policies, and environment boundaries.
- **[Development Guide](DEVELOPMENT.md)** — Local environment setup, build/validation commands, and branch workflow.
- **[Deployment & Operations](DEPLOYMENT.md)** — Production hosting architecture, Supabase provisioning, migration rollout, and backup/recovery considerations.

## Operator Documentation

- **[Operator User Guide](USER_GUIDE.md)** — Step-by-step guide for running an auction day in OSL: setup, live bidding, unsold rounds, retained players, stopping an auction, and complete data reset.
