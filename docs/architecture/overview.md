# Architecture overview

## Style: modular monolith

RetailOS POS is a single deployable backend with business domains kept cohesive and communicating through explicit service interfaces — not microservices. This is cheaper to operate and reason about for a small-business SaaS product while still leaving room to extract a service later if one domain genuinely needs it.

## Backend module convention

Each business module (once Phase 2+ introduces them) follows:

```
backend/src/modules/<domain>/
  <domain>.routes.ts        HTTP endpoints only
  <domain>.controller.ts    Translates HTTP <-> service calls, no business logic
  <domain>.service.ts       Business workflows, orchestration, rules
  <domain>.repository.ts    Persistence (Supabase/Postgres queries)
  <domain>.schema.ts        Zod input/output validation
  <domain>.types.ts         Shared TypeScript contracts
  <domain>.test.ts          Unit/integration tests
```

Rules:
- No business logic in routes or controllers.
- No scattered direct database calls from outside a module's repository file.
- Modules talk to each other through exported service functions, not by reaching into another module's repository.

## Backend core (Phase 0)

- `src/config/env.ts` — Zod-validated environment contract. The process refuses to start with a readable error if configuration is invalid or missing.
- `src/core/logging/logger.ts` — Pino structured logger; pretty-printed in development, JSON in production; redacts auth headers/tokens/secrets.
- `src/core/errors/` — `AppError` hierarchy (`ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`) plus a single centralised Fastify error handler. Routes throw typed errors; they never format their own error responses.
- `src/integrations/supabase/client.ts` — two client factories: a service-role client (server-trusted operations, bypasses RLS) and a user-scoped client (per-request, respects RLS). The service-role key never leaves the backend process.
- `src/app.ts` / `src/server.ts` — `buildApp()` assembles the Fastify instance (plugins, error handler, routes) without binding a port, so tests can use `app.inject()`; `server.ts` is the actual process entrypoint with graceful shutdown on SIGINT/SIGTERM.
- `src/plugins/health.plugin.ts` — unauthenticated `GET /health` liveness probe.

## Backend core added in Phase 2

- `src/core/context.ts` — `DatabaseAccess` (service client, per-user client, token verification) injected into `buildApp`, so tests can supply their own.
- `src/core/auth/` — `auth-guards.ts` (`authenticate`, `authorize(permission)` route guards), `membership-resolver.ts` (server-side membership/permission lookup), `token-errors.ts` (bad token → 401 vs auth outage → 503).
- `src/core/db/db-errors.ts` — maps database errors (including the custom `RO001`–`RO004` codes) to application errors.
- `src/core/audit/audit.ts`, `src/core/security/tokens.ts` — audit entries; invitation token generation and hashing.
- `src/modules/{me,businesses,branches,employees}/` — feature modules (routes, controller/service/repository/schema), registered under `/v1` in `app.ts`.

Details, flows and rules: [auth-and-tenancy.md](./auth-and-tenancy.md).

Directories that exist but are intentionally empty placeholders until their phase (`core/middleware`, `integrations/{printers,barcode,payments}`) carry a `.gitkeep` explaining why.

## Frontend

The design system, component library, router, layouts and page lifecycle (Phase 1) are documented in [frontend.md](./frontend.md). Core services that predate it:

- `src/main.js` — entry point: loads global styles, starts the app (`src/app/app.js`), registers the service worker in production builds only.
- `src/core/api/client.js` — thin `fetch` wrapper with a typed `ApiError`. No auth header injection yet — that lands in Phase 2 with Supabase Auth, deliberately not stubbed out beforehand.
- `src/core/events/event-bus.js` — minimal pub/sub used to decouple core services from UI.
- `src/core/events/connectivity.js` — wraps `navigator.onLine` / online/offline events through the event bus.
- `src/core/offline/register-service-worker.js` — registers `public/sw.js`, exposes an update-available signal (surfaced as a toast) and reloads only after the user accepts the update.
- `src/core/storage/local-preferences.js` — small `localStorage` wrapper for non-sensitive UI preferences only (theme, sidebar state). This is **not** the offline business-data store; see [pwa-foundation.md](./pwa-foundation.md).

Module folders under `src/modules/*` without a page file are still empty scaffolding; their routes render an honest "arrives in Phase N" page.

## Database

The schema is defined only by SQL migrations in `supabase/migrations/`. Phase 2 added identity and tenancy (profiles, businesses, branches, roles and permissions, memberships, invitations, audit log) with Row Level Security. See [../database/README.md](../database/README.md) for the ERD and policies and [auth-and-tenancy.md](./auth-and-tenancy.md) for how requests are authorised. Products and inventory arrive in Phase 3. See the master prompt's database-domain table for the planned entities.
