# ADR 0001: Core technology stack

## Status

Accepted.

## Context

RetailOS POS needs to be commercially credible for small/medium South African retailers while remaining a single developer/small-team's maintenance burden. The product blueprint specifies the stack explicitly rather than leaving it open.

## Decision

- **Backend framework: Fastify, not Express.** Despite some generated reference material mentioning Express, Fastify is used throughout for its schema-based validation, plugin encapsulation, and typed ecosystem. Do not introduce Express.
- **Frontend: Vite + Vanilla JavaScript (ES Modules), no framework.** No React/Vue/Angular. Modularity comes from disciplined module/component organisation, not a framework's component model.
- **Language: TypeScript on the backend, plain JS (ESM) on the frontend.**
- **Database/Auth: Supabase (PostgreSQL + Auth + Storage), with PostgreSQL Row Level Security as a second enforcement layer alongside backend RBAC.**
- **Validation: Zod**, used for both environment configuration and (from Phase 2 onward) request/response schemas.
- **Architecture: modular monolith.** One deployable backend; business domains separated by convention (routes/controller/service/repository/schema/types/tests), not by network boundary. No microservices.

## Consequences

- Backend code must avoid Express-specific idioms (middleware signatures, `req`/`res` patterns) found in generic tutorials.
- Frontend code must avoid reaching for npm packages that assume a framework (e.g. component libraries built for React).
- Every protected backend route must independently verify tenant/permission claims — RLS is a safety net, not the only check, and the frontend is never trusted for authorization decisions.
