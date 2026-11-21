# RetailOS POS

A modular, offline-aware Point of Sale and retail management platform for small and medium-sized retailers, initially targeting South Africa.

> **Status:** Phase 2 — accounts, businesses, branches, employees, roles and database-level tenant isolation. Sign-in, business set-up, branch and staff management and the audit log work end to end. Products, checkout, inventory and the rest of the business modules are not built yet; their screens state which phase delivers them. See [docs/CLAUDE_MASTER_PROMPT.md](docs/CLAUDE_MASTER_PROMPT.md) for the full specification and phase roadmap.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | Vite + Vanilla JavaScript (ES Modules) + HTML5/CSS3, installable PWA, Lucide icons, Inter font |
| Backend | Node.js + TypeScript + Fastify, REST API, Zod validation, rate limiting |
| Database/Identity | Supabase PostgreSQL + Supabase Auth, Row Level Security, SQL migrations |
| Logging | Pino (structured JSON in production, pretty-printed in development) |
| Testing | Vitest (unit, and integration against a real local Postgres), Playwright (end-to-end against the real stack) |

Architecture is a **modular monolith** — one deployable backend, cleanly separated business domains. See [docs/architecture/overview.md](docs/architecture/overview.md).

## Repository layout

```
retailos-pos/
├── frontend/         Vite + Vanilla JS PWA
├── backend/          Fastify + TypeScript API
├── supabase/         SQL migrations, CLI config (local stack settings)
├── docs/             Architecture, API, database, deployment, hardware, ADRs
├── tests/e2e/        Playwright end-to-end tests (real browser, backend and database)
└── .github/workflows CI
```

## Prerequisites

- Node.js 22.22+ or 24.15+ (24 LTS recommended; the frontend test tooling requires it) and npm 10+
- A Supabase project for real use, plus its keys (see below)
- **Docker Desktop** and the [Supabase CLI](https://supabase.com/docs/guides/cli) for the database, integration and end-to-end tests (they run a throwaway Supabase locally and never touch your hosted project)

## Setup

```bash
npm install

cp .env.example backend/.env
cp .env.example frontend/.env   # only VITE_-prefixed vars are read
```

Edit both files with your Supabase project's values (Supabase dashboard → Project Settings → API Keys). The URL and the public (anon/publishable) key go in both files. `SUPABASE_SERVICE_ROLE_KEY` (the secret key) must only ever exist in `backend/.env` — never in the frontend, a chat or a commit. Both `.env` files are git-ignored.

Then apply the database schema to your Supabase project: see [docs/deployment/README.md](docs/deployment/README.md) (`supabase link` + `supabase db push`).

## Running the apps

```bash
npm run dev             # backend (port 4000) + frontend (port 5173) together
npm run dev:backend     # backend only
npm run dev:frontend    # frontend only
```

Visit http://localhost:5173 and create an account; you will be guided through setting up your business. `/pos` is the cashier screen layout. Development builds also serve a component library at `/dev/components`. Swagger/OpenAPI docs are at http://localhost:4000/docs.

**Developing against a local database instead of your hosted project** (safe to experiment; needs Docker):

```bash
npm run db:start        # local Supabase in Docker, migrations applied
supabase status -o env  # prints the local URL and keys to put in backend/.env and frontend/.env
npm run db:stop
```

> Stop any running dev servers before running `npm install` — on Windows they lock files in `node_modules` and the install silently half-completes.

## Quality checks

```bash
npm run lint              # ESLint across the repo
npm run format:check      # Prettier check
npm run typecheck         # TypeScript, backend
npm test                  # Unit tests: backend + frontend (no Docker needed)
npm run test:integration  # Row Level Security + API tests against local Supabase (needs `npm run db:start`)
npm run test:e2e          # Browser journeys against the real stack (needs `npm run db:start` and `npx playwright install chromium` once)
npm run build             # production build, both workspaces
```

## Environment variables

See [.env.example](.env.example) for the full list. The backend fails fast at startup with a readable error if required variables are missing or malformed (see `backend/src/config/env.ts`).

## What's deliberately not here yet

- Products, inventory, checkout, payments, registers, suppliers, customers, reports — Phases 3–8. The POS screen is the cashier *layout* only; its controls are disabled until Phases 3–4.
- Password reset, profile editing and emailed invitations (invitation links are copied and sent by hand). See "Known limitations" in [docs/architecture/auth-and-tenancy.md](docs/architecture/auth-and-tenancy.md).
- A screen for the audit log (entries are recorded already).
- The offline transaction engine (IndexedDB queue, sync, conflict resolution) — only PWA installability and app-shell caching exist today. See [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md).

## Documentation

- [docs/architecture/overview.md](docs/architecture/overview.md) — module convention, backend structure.
- [docs/architecture/auth-and-tenancy.md](docs/architecture/auth-and-tenancy.md) — sign-in, businesses, roles and permissions, how every request is authorised, how to add tenant-safe features.
- [docs/architecture/frontend.md](docs/architecture/frontend.md) — design system, components, router, route guards, page lifecycle, how to add a screen.
- [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md) — what the PWA scaffolding does and does not do.
- [docs/database/README.md](docs/database/README.md) — schema, ERD, row level security, migrations.
- [docs/api/README.md](docs/api/README.md) — endpoint reference.
- [docs/deployment/README.md](docs/deployment/README.md) — environment variables and the hosted Supabase checklist.
- [docs/decisions/](docs/decisions/) — Architecture Decision Records.
- [docs/CLAUDE_MASTER_PROMPT.md](docs/CLAUDE_MASTER_PROMPT.md) — full engineering specification and working agreement.
