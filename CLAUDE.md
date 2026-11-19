# RetailOS POS — project instructions

Full specification: [docs/CLAUDE_MASTER_PROMPT.md](docs/CLAUDE_MASTER_PROMPT.md). Read it before making changes — it is the source of truth for scope, architecture, business rules and phase sequencing.

## Working agreement (summary)

- Work **one phase at a time**. Do not start the next phase without explicit approval.
- Stack is fixed: Fastify (not Express) on the backend, Vanilla JS/ES Modules (no frontend framework) on the frontend, Supabase Postgres/Auth.
- Never trust `business_id`, `branch_id`, role or permission values sent by the browser — resolve and verify them server-side on every protected request.
- Never expose the Supabase service-role key to the browser.
- Financial calculations (prices, discounts, tax, totals) are authoritative on the server, not the client.
- Completed sales are immutable — use refunds/reversals/adjustments, never deletion.
- A frontend mockup with no working backend behind it is not "done".

## Current status

Phase 0 (foundation) complete. Phase 1 (design system, app shell, routing, components, themes) implemented on branch `phase-1/ui-foundation`, pending review. See [docs/architecture/overview.md](docs/architecture/overview.md), [docs/architecture/frontend.md](docs/architecture/frontend.md) and [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md) for what exists and what is deliberately deferred.

Frontend conventions: build DOM with `h()` (never `innerHTML` with dynamic data); use design tokens from `frontend/src/styles/tokens.css`; screens for later phases show an honest "arrives in Phase N" page, never mock data.

Tooling note: if Vitest/Vite fail with "Cannot find native binding" (rolldown), the lockfile lost its optional platform packages (npm bug npm/cli#4828). Fix by deleting `node_modules` + `package-lock.json` and running `npm install` once at the root.
