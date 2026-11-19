# RetailOS POS

A modular, offline-aware Point of Sale and retail management platform for small and medium-sized retailers, initially targeting South Africa.

> **Status:** Phase 1 — design system, app shell, routing and reusable components. No business modules (products, checkout, inventory, etc.) work yet; their screens state which phase delivers them. See [docs/CLAUDE_MASTER_PROMPT.md](docs/CLAUDE_MASTER_PROMPT.md) for the full specification and phase roadmap.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | Vite + Vanilla JavaScript (ES Modules) + HTML5/CSS3, installable PWA, Lucide icons, Inter font |
| Backend | Node.js + TypeScript + Fastify, REST API, Zod validation |
| Database/Identity | Supabase PostgreSQL + Supabase Auth, Row Level Security |
| Logging | Pino (structured JSON in production, pretty-printed in development) |
| Testing | Vitest (unit/integration; jsdom for the frontend), Playwright (e2e against the production build) |

Architecture is a **modular monolith** — one deployable backend, cleanly separated business domains. See [docs/architecture/overview.md](docs/architecture/overview.md).

## Repository layout

```
retailos-pos/
├── frontend/         Vite + Vanilla JS PWA
├── backend/          Fastify + TypeScript API
├── supabase/         SQL migrations, seed data, CLI config
├── docs/             Architecture, API, database, deployment, hardware, ADRs
├── tests/            Cross-cutting e2e / integration tests
└── .github/workflows CI
```

## Prerequisites

- Node.js 22.22+ or 24.15+ (24 LTS recommended; the frontend test tooling requires it) and npm 10+
- A Supabase project (or the Supabase CLI for local development) — required even in Phase 0 because the backend validates its presence at startup

## Setup

```bash
npm install

cp .env.example backend/.env
cp .env.example frontend/.env   # only VITE_-prefixed vars are read
```

Edit `backend/.env` and `frontend/.env` with real Supabase project values. `SUPABASE_SERVICE_ROLE_KEY` must only ever exist in `backend/.env` — never in the frontend.

## Running the apps

```bash
npm run dev             # backend (port 4000) + frontend (port 5173) together
npm run dev:backend     # backend only
npm run dev:frontend    # frontend only
```

Visit http://localhost:5173 for the back office, http://localhost:5173/pos for the cashier screen, and (development builds only) http://localhost:5173/dev/components for the component library. The top-bar status pill checks the backend's `/health` endpoint. Swagger/OpenAPI docs are served at http://localhost:4000/docs.

## Quality checks

```bash
npm run lint             # ESLint across frontend + backend
npm run format:check     # Prettier check
npm run typecheck        # TypeScript, backend
npm test                 # Vitest, backend + frontend
npm run test:frontend    # Vitest (jsdom), frontend only
npm run test:e2e         # Playwright against the production build (run `npx playwright install chromium` once first)
npm run build            # production build, both workspaces
```

## Environment variables

See [.env.example](.env.example) for the full list. The backend fails fast at startup with a readable error if required variables are missing or malformed (see `backend/src/config/env.ts`).

## What's deliberately not here yet

- No business modules (auth, products, checkout, inventory, etc.) — Phase 2 onward. The POS screen is the cashier *layout* only; its controls are disabled until Phases 3–4.
- No sign-in — every screen is reachable without authentication until Phase 2.
- No database schema or migrations — Phase 2/3.
- No full offline transaction engine (IndexedDB queue, sync, conflict resolution) — only PWA installability and app-shell caching exist today. See [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md).

## Documentation

- [docs/architecture/overview.md](docs/architecture/overview.md) — module convention, backend structure.
- [docs/architecture/frontend.md](docs/architecture/frontend.md) — design system, components, router, page lifecycle, how to add a screen.
- [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md) — what the PWA scaffolding does and does not do.
- [docs/decisions/](docs/decisions/) — Architecture Decision Records.
- [docs/CLAUDE_MASTER_PROMPT.md](docs/CLAUDE_MASTER_PROMPT.md) — full engineering specification and working agreement.
