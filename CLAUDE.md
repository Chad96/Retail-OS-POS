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

Phases 0 (foundation), 1 (design system, app shell, components) and 2 (accounts, businesses, branches, employees, roles, RLS) are merged to `main`, and the Phase 2 migration has been applied to the hosted Supabase project. Phase 3 is split into three slices, one PR each. Slice 3a (products, variants, barcodes, categories, VAT; see [docs/architecture/catalogue.md](docs/architecture/catalogue.md)) is merged and its migration is applied to the hosted project. Slice 3b (branch stock levels, append-only movements, adjustments, reversals, reorder levels, valuation; see [docs/architecture/stock.md](docs/architecture/stock.md)) is merged and its migration is applied to the hosted project. Slice 3c is delivered as two PRs. The first (two-step transfers between branches and stocktakes; see [docs/architecture/stock.md](docs/architecture/stock.md)) is merged and its migration is applied to the hosted project. The second (CSV import/export and one main product picture; see [docs/architecture/catalogue.md](docs/architecture/catalogue.md)) is on branch `phase-3c/csv-and-images`; its migrations (`product_import`, `product_images`) have NOT been applied to the hosted project. See [docs/architecture/overview.md](docs/architecture/overview.md), [docs/architecture/auth-and-tenancy.md](docs/architecture/auth-and-tenancy.md), [docs/architecture/frontend.md](docs/architecture/frontend.md), [docs/database/README.md](docs/database/README.md) and [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md) for what exists and what is deliberately deferred.

Frontend conventions: build DOM with `h()` (never `innerHTML` with dynamic data); use design tokens from `frontend/src/styles/tokens.css`; screens for later phases show an honest "arrives in Phase N" page, never mock data. Frontend permission checks (`workspace.can`, route guards) only shape the UI — the backend is the authority.

Tenancy conventions (details in docs/architecture/auth-and-tenancy.md): every tenant table has `business_id`, composite `(id, business_id)` foreign keys, RLS enabled, `select`-only grants to `authenticated`, and a tenant-isolation test. Browsers never write directly. Guard backend routes with `guards.authorize('permission')`; read through `ctx.db.forUser(token)`, write through the service client scoped by the verified `business.businessId`, and record an audit entry. Schema changes are new migrations only — never edit an applied migration or the hosted database by hand, and never `supabase db push` to the hosted project without the user's explicit go-ahead.

Testing: `npm test` (unit, no Docker); `npm run test:integration` and `npm run test:e2e` need `npm run db:start` (local Supabase in Docker) and never touch the hosted project.

Tooling notes:
- **Stop any running dev servers (`npm run dev`) before `npm install`.** On Windows they lock files in `node_modules`, and npm half-completes the install.
- **Never regenerate `package-lock.json` from scratch** (deleting it and running `npm install`). The frontend workspace has a nested Vite 6 next to the root Vite 8, and a from-scratch resolve silently drops `rollup` and bumps `esbuild`, which breaks the build. To add a dependency: edit `package.json` by hand, stop dev servers, delete `node_modules` (root, `frontend/` and `backend/`) but keep the lockfile, and run `npm install` once.
- npm also omits optional platform packages (npm/cli#4828), which breaks Linux CI ("Cannot find native binding" from Vitest/Vite). After any install, compare against `git show main:package-lock.json`: nothing should be removed (`@rolldown/binding-*`, `lightningcss-*`, `@rollup/rollup-*`, wasm runtimes) and no existing package should change version. Copy any dropped entries back from `main`, then run `npm ci` to prove the lockfile matches `package.json`.
- Secrets: never ask for or accept keys in chat; they belong in the git-ignored `.env` files. Rotate any key that was pasted anywhere.
