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

Phases 0 (foundation), 1 (design system, app shell, components), 2 (accounts, businesses, branches, employees, roles, RLS) and 3 (products, variants, barcodes, categories, VAT, branch stock, movements, adjustments, transfers, stocktakes, CSV import/export, product pictures) are merged to `main`, and every migration up to `20261126090000_product_images.sql` has been applied to the hosted Supabase project. Phase 3 is documented in [docs/architecture/catalogue.md](docs/architecture/catalogue.md) and [docs/architecture/stock.md](docs/architecture/stock.md). Phase 4 (checkout) is approved and split into three slices, one PR each: 4a (the till, server-priced sales, discounts, cash and card payments, invoice numbers, stock effect; see [docs/architecture/checkout.md](docs/architecture/checkout.md)) is merged to `main` (PR #9), but its migration (`20261127090000_sales.sql`) has not been confirmed as applied to the hosted project — it was not applied as of the last status, so check before relying on it; 4b (receipts, sales history, parked sales; same doc) is built on branch `phase-4b/receipts-history` with a new migration (`20261128090000_parked_sales.sql`) that has NOT been applied to the hosted project; 4c (refunds as credit notes, and exchanges; same doc) is built on branch `phase-4c/refunds`, stacked on 4b, with a new migration (`20261129090000_refunds.sql`) that has NOT been applied to the hosted project; exchanges are two linked transactions, not one netted settlement (documented limitation). Receipts are headed "Tax invoice" only for VAT-registered businesses up to R5 000 and say plainly when they are not a full tax invoice: that wording needs tax review before commercial use. Decisions made for Phase 4: selling beyond counted stock is allowed with a warning; cash is rounded to 5c when the whole sale is paid in cash; only owners and managers discount; only owners and managers refund. See [docs/architecture/overview.md](docs/architecture/overview.md), [docs/architecture/auth-and-tenancy.md](docs/architecture/auth-and-tenancy.md), [docs/architecture/frontend.md](docs/architecture/frontend.md), [docs/database/README.md](docs/database/README.md) and [docs/architecture/pwa-foundation.md](docs/architecture/pwa-foundation.md) for what exists and what is deliberately deferred.

Frontend conventions: build DOM with `h()` (never `innerHTML` with dynamic data); use design tokens from `frontend/src/styles/tokens.css`; screens for later phases show an honest "arrives in Phase N" page, never mock data. Frontend permission checks (`workspace.can`, route guards) only shape the UI — the backend is the authority.

Tenancy conventions (details in docs/architecture/auth-and-tenancy.md): every tenant table has `business_id`, composite `(id, business_id)` foreign keys, RLS enabled, `select`-only grants to `authenticated`, and a tenant-isolation test. Browsers never write directly. Guard backend routes with `guards.authorize('permission')`; read through `ctx.db.forUser(token)`, write through the service client scoped by the verified `business.businessId`, and record an audit entry. Schema changes are new migrations only — never edit an applied migration or the hosted database by hand, and never `supabase db push` to the hosted project without the user's explicit go-ahead.

Testing: `npm test` (unit, no Docker); `npm run test:integration` and `npm run test:e2e` need `npm run db:start` (local Supabase in Docker) and never touch the hosted project.

Tooling notes:
- **Stop any running dev servers (`npm run dev`) before `npm install`.** On Windows they lock files in `node_modules`, and npm half-completes the install.
- **Never regenerate `package-lock.json` from scratch** (deleting it and running `npm install`). The frontend workspace has a nested Vite 6 next to the root Vite 8, and a from-scratch resolve silently drops `rollup` and bumps `esbuild`, which breaks the build. To add a dependency: edit `package.json` by hand, stop dev servers, delete `node_modules` (root, `frontend/` and `backend/`) but keep the lockfile, and run `npm install` once.
- npm also omits optional platform packages (npm/cli#4828), which breaks Linux CI ("Cannot find native binding" from Vitest/Vite). After any install, compare against `git show main:package-lock.json`: nothing should be removed (`@rolldown/binding-*`, `lightningcss-*`, `@rollup/rollup-*`, wasm runtimes) and no existing package should change version. Copy any dropped entries back from `main`, then run `npm ci` to prove the lockfile matches `package.json`.
- Secrets: never ask for or accept keys in chat; they belong in the git-ignored `.env` files. Rotate any key that was pasted anywhere.
