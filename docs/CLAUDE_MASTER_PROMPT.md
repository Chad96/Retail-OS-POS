# RETAILOS POS — MASTER ENGINEERING SPECIFICATION

## PROJECT OVERVIEW

Build a professional, production-oriented Point of Sale (POS) and Retail Management System called RetailOS POS.

This is a serious commercial software project, not a tutorial, toy application, or simple CRUD portfolio project. It must be suitable for real-world small and medium-sized retail businesses, initially targeting South Africa, and demonstrate senior-level software engineering through clean architecture, modular design, financial correctness, security, offline-aware workflows, hardware integration, automated testing, documentation and exceptional UI/UX.

Support multiple independent businesses, multiple branches per business and employees with configurable permissions.

## 1. TECHNOLOGY STACK

Frontend:
- Vite, Vanilla JavaScript (ES Modules), HTML5 and custom CSS3.
- No React, Vue, Angular or other frontend framework.
- Modular JavaScript, reusable UI components and a lightweight router.
- Lucide icons, Chart.js, Dexie.js/IndexedDB and Day.js only where justified.

Backend:
- Node.js, TypeScript and Fastify.
- REST API.
- Zod validation.
- Pino structured logging.
- Swagger/OpenAPI documentation.

Data and identity:
- Supabase PostgreSQL, Supabase Auth and Supabase Storage.
- PostgreSQL Row Level Security.
- Supabase CLI and version-controlled SQL migrations.
- Never expose the Supabase service-role key to the browser.

Testing and operations:
- Vitest, Playwright and real PostgreSQL integration tests.
- Vercel frontend; Render or equivalent Node hosting for backend.
- Sentry or equivalent error monitoring.
- Keep deployment choices replaceable.

## 2. ARCHITECTURE

Use a modular monolith. Do not introduce microservices.

Organise each backend business module into routes, controllers, services, repositories, schemas, types and tests where appropriate.

Routes define endpoints. Controllers handle HTTP concerns. Services contain business workflows. Repositories encapsulate persistence. Schemas validate inputs. Types define contracts. Tests verify behaviour.

Avoid business logic in controllers, scattered direct database calls, circular dependencies, giant files and unnecessary abstractions. Use dependency injection where it improves testability and modularity. Modules must communicate through clear interfaces.

## 3. BUSINESS MODULES

Implement these domains over the phased roadmap:
1. Authentication and authorization.
2. Business and branch management.
3. Employee, role and permission management.
4. Dashboard.
5. Product and category management.
6. SKU, barcode and variant management.
7. Inventory, stock movements, adjustments and transfers.
8. Suppliers and purchasing.
9. Goods receiving.
10. Customers and loyalty.
11. Point of Sale.
12. Sales and payments.
13. Refunds and exchanges.
14. Registers, shifts and cash management.
15. Reports and analytics.
16. Notifications and audit logging.
17. Business settings.
18. Hardware integration.
19. Offline synchronisation.

## 4. POS REQUIREMENTS

Implement fast product search, category filtering, USB keyboard-wedge barcode scanning, cart management, quantity adjustment, discounts, tax calculations, optional customer assignment, parked/resumed transactions, cash payment, externally confirmed card-payment recording, split payments, payment validation, receipts, transaction history, refunds and exchanges.

Optimise checkout for speed. Support keyboard navigation and shortcuts. Keep barcode input, cart, totals and payment action immediately accessible.

The scanner handler must support configurable suffix/timeout behaviour and must not assume every scanner is identical.

## 5. INVENTORY

Support products, categories, SKUs, multiple barcodes, variants, cost/selling prices, configurable tax categories, branch-level stock, stock movement history, adjustments, transfers, stocktaking, low-stock alerts, inventory valuation, damaged/expired stock workflows, CSV import/export and product images.

Record every stock movement. Do not arbitrarily edit historical movements; use auditable adjustment/reversal records.

## 6. PURCHASING AND SUPPLIERS

Support suppliers, purchase orders, optional approvals, partial deliveries, goods-received notes, supplier invoice references, purchase history and cost-price changes with audit history. Stock should update only when goods are received and confirmed.

## 7. REGISTERS AND CASH

Support register opening/closing, opening floats, cash sales, cash-in/out, approved payouts, expected versus counted cash, discrepancy reasons, manager approvals, shift history and reconciliation.

## 8. CUSTOMERS AND REPORTING

Customer capture must be optional for walk-in sales. Support profiles, purchase history, notes, loyalty points and configurable rewards.

Reports should cover daily/weekly/monthly sales, gross profit, COGS, best/slow-moving products, sales by category/employee/branch/payment method, stock valuation, refunds, register reconciliation and tax reporting. Provide CSV/PDF exports.

## 9. FINANCIAL INTEGRITY

This is critical:
- Coordinate sale, sale-item, payment and inventory writes atomically where appropriate.
- Use idempotency keys to prevent duplicate sales during retries.
- Protect concurrent stock updates.
- Recalculate authoritative prices, discounts, tax and totals on the server.
- Use integer minor units or PostgreSQL NUMERIC with a documented rounding policy; never rely on JavaScript floating point as the source of truth.
- Preserve immutable completed transaction history.
- Use refunds, reversals and adjustments rather than deleting completed sales.
- Generate invoice numbers safely on the server per configured business series.
- Reconcile sales, payment allocations, refunds and cash movements.
- Store sale-time snapshots of item description, SKU, price and tax treatment.
- Never claim an external card payment succeeded without confirmation from the provider/terminal.

## 10. MULTI-TENANCY AND SECURITY

A business is the tenant boundary; it may own multiple branches. Verify Supabase access tokens on the backend and resolve membership/permissions server-side. Apply PostgreSQL RLS. Validate tenant and branch membership for every protected operation. Do not trust business_id, branch_id, role or permission values supplied by the browser.

Test that one business cannot read, modify, export or access another business's records or storage objects. Keep service-role credentials server-side. Implement rate limiting, secure headers, input validation, safe errors, audit logs and secure secret management.

## 11. SOUTH AFRICAN MARKET

Support ZAR, South African date/number formatting, configurable and versioned VAT settings, tax invoice/receipt generation, business VAT details and tax reports. Do not hardcode rates or statutory thresholds across the codebase. Validate full/abridged tax invoice rules against current SARS guidance before commercial use. Consider POPIA through data minimisation, access controls, secure processing, retention and privacy-conscious customer management. Obtain professional tax/legal review before production use.

## 12. OFFLINE-FIRST

Use IndexedDB through Dexie.js and a service worker where appropriate. Persist an approved local product cache and durable queue of locally recorded transactions. Define states such as LOCAL_PENDING, SYNCING, SYNCED, SYNC_FAILED and REQUIRES_REVIEW.

Use durable idempotency keys, retry with backoff, conflict detection and explicit reconciliation. Do not silently discard queued sales. Define conflict handling for stock, prices, discounts and invoice numbering. Cash may be allowed offline under explicit policy; do not assume card payments succeed offline. Show sync state and explain local-device data-loss risks before sync.

## 13. HARDWARE

Create an independent hardware adapter layer.

Barcode scanner: support keyboard-wedge USB devices first, configurable scanner behaviour, barcode detection and product lookup.

Thermal printer: begin with browser print styles for 58mm and 80mm paper and the OS print dialog. Later add a desktop/hardware bridge for direct ESC/POS, cutter and status functions where supported. Do not promise universal browser USB access.

Cash drawer: support compatible printer-triggered drawers, permission checks and audit records.

Payments: create a provider adapter. Never store card PAN/CVV or sensitive credentials.

Keep hardware implementation independent of POS business logic. Consider an Electron shell later if direct device communication is needed.

## 14. UI/UX

Create a premium, minimal, modern commercial SaaS interface. Do not use a generic Bootstrap admin template or repetitive generic cards.

Use custom CSS variables, consistent spacing, strong typography hierarchy, restrained colour, subtle borders/shadows, Lucide icons, polished tables, accessible forms, purposeful transitions and responsive layouts. Implement light and dark modes.

Build reusable buttons, inputs, selects, dropdowns, modals, drawers, tables, pagination, tabs, badges, tooltips, notifications, confirmation dialogs, skeletons and empty states.

Every screen must include suitable loading, empty, error, success and disabled states. Use semantic HTML, keyboard accessibility, visible focus and adequate contrast. Avoid unnecessary scrollbars and poorly sized layouts.

The POS screen has its own cashier-optimised layout: always-accessible barcode/search input, product grid, visible cart, clear subtotal/discount/tax/total breakdown, large payment action and minimal navigation. The interface must be functional, not just a mockup.

## 15. TESTING

Use unit tests for domain rules, integration tests for API/database workflows and Playwright for end-to-end user journeys. Test against PostgreSQL for critical constraints and RLS behaviour; do not rely only on mocks.

Prioritise authentication, permissions, tenant isolation, product management, inventory, checkout, VAT, payments, refunds, register reconciliation, idempotency and offline sync.

## 16. DOCUMENTATION

Maintain README, architecture overview, system diagrams, database ERD, API docs, module docs, environment setup, migration guide, testing guide, deployment guide, hardware guide, security documentation and Architecture Decision Records. Keep docs updated with code.

## 17. REPOSITORY ORGANISATION

Use a clear monorepo:
- frontend/src/app, core, components, modules, styles, services and workers.
- backend/src/config, core, modules, integrations, plugins, app.ts and server.ts.
- supabase/migrations, seed.sql and config.toml.
- docs/architecture, api, database, deployment, hardware and decisions.
- tests/e2e and tests/integration.
- .github/workflows, root package.json and .env.example.

Feature modules should own their views/components/services/styles. Shared components must remain generic and reusable.

## 18. DEVELOPMENT PHASES

Phase 0: Foundation, monorepo, Vite, backend, Supabase configuration, environment validation, logging, errors, linting, CI and docs.

Phase 1: Design system, app shell, routing, reusable components, responsive layout and themes.

Phase 2: Authentication, business onboarding, branches, employees, RBAC and RLS.

Phase 3: Products, categories, barcodes, variants and inventory.

Phase 4: POS checkout, scanner input, cart, tax, discounts, payments, receipts and refunds.

Phase 5: Registers, cash movements, shifts and reconciliation.

Phase 6: Suppliers, purchase orders and goods receiving.

Phase 7: Customers and loyalty.

Phase 8: Analytics and reports.

Phase 9: PWA installation, service worker, offline persistence and synchronisation.

Phase 10: Hardware integration, real-device testing and evaluate the future Electron desktop wrapper.

Phase 11: Security, performance, backups, monitoring, deployment and production readiness.

Do not advance phases without completing tests, documentation and a review of the current phase.

## 19. WORKING AGREEMENT

Before changing code:
1. Inspect the repository and existing conventions.
2. Read the project specification and relevant docs.
3. Explain the implementation plan and files affected.
4. Identify database changes, risks and tests.

After changes:
1. Run relevant tests, lint and type checks.
2. Verify frontend/backend startup.
3. Verify API behaviour and database policies where applicable.
4. Review security and tenant boundaries.
5. Update docs and migrations.
6. Summarise changes, commands, results and remaining limitations.

Never claim a feature is complete if it is only a frontend mockup. Do not hide failing tests. Do not silently skip requirements. Do not add dependencies without justification. Do not hardcode demo data into production paths. Do not create giant files or duplicate business logic.

## 20. FIRST TASK — PHASE 0 ONLY

Start by inspecting the repository. If empty, establish the project foundation. If files already exist, inspect them before modifying anything.

Implement Phase 0 only:
- Repository structure.
- PWA foundation: manifest, icon strategy, service-worker scaffolding and installability checks (without implementing the full offline transaction engine yet).
- Root package configuration.
- Vite frontend configuration.
- Vanilla JS application entry and initial shell.
- Node.js, TypeScript and Fastify backend configuration.
- Fastify app bootstrap and server entry.
- Supabase server/client configuration appropriate to the backend.
- Environment variable validation.
- Centralised error handling.
- Structured logging.
- ESLint and Prettier.
- Health-check endpoint.
- Development scripts.
- Git ignore and environment example.
- Initial CI workflow.
- Initial architecture and setup documentation.

Do not implement business modules or the full offline transaction engine yet. Establish only the PWA foundation needed for installability and later offline work.

At completion, report:
- Files and folders created.
- Architecture and key decisions.
- Installation steps.
- Environment setup.
- How to run frontend and backend.
- How to run lint, typecheck and tests.
- Any remaining manual setup.

Then STOP and wait for explicit approval before Phase 1.

FINAL EXPECTATION

Build RetailOS POS as a maintainable, secure and commercially credible retail platform. Prioritise engineering quality, financial correctness, tenant isolation, reliability and exceptional UI/UX over feature count or speed.

## 12A. INSTALLABLE PWA, OFFLINE OPERATION AND FUTURE DESKTOP APP

RetailOS must be designed as an installable Progressive Web Application (PWA), while keeping a future Electron desktop wrapper possible without rewriting the business application.

### PWA installation
- Add a valid web app manifest with name, short name, icons, theme/background colours and standalone display mode.
- Add suitable application icons and install metadata.
- Ensure the application can be installed from supported browsers such as Chrome and Edge.
- Support launching in a standalone application window.
- Provide a clear update strategy so users are not unexpectedly interrupted during checkout.
- Keep the PWA secure and served over HTTPS in production.

### Offline application shell
- Implement a service worker to cache the application shell and carefully selected static assets.
- Use an explicit caching strategy for static assets and API data; do not blindly cache authenticated or sensitive responses.
- Ensure an already-installed application can open when the network is unavailable.
- Display clear online/offline and synchronisation status.
- Handle service-worker updates safely, with user-friendly prompts when a refresh is required.

### Local persistence
- Use IndexedDB through Dexie.js for approved local data.
- Cache the product catalogue, categories, required pricing/tax configuration and other data needed for the permitted offline workflow.
- Persist locally created cash transactions in a durable queue.
- Request persistent browser storage where supported and explain local-device storage limitations.
- Scope local records to the business, branch, device and authenticated user as appropriate.
- Do not store secrets, service-role keys or payment-card data locally.

### Offline sales and synchronisation
- Offline cash sales may be enabled only under an explicit business policy.
- Do not mark card payments successful while offline unless a payment provider explicitly supports and confirms that flow.
- Give each locally created transaction a durable unique idempotency key.
- Use explicit states such as LOCAL_PENDING, SYNCING, SYNCED, SYNC_FAILED and REQUIRES_REVIEW.
- Implement retry with backoff, duplicate prevention, server acknowledgements and recovery after refresh/restart.
- Do not rely exclusively on Background Sync; provide reliable foreground synchronisation whenever the application is active and connectivity returns.
- Do not silently discard queued transactions.
- The server remains the authoritative source of truth after successful synchronisation.

### Inventory and multi-register conflicts
- Define a documented policy for stock sold by multiple disconnected registers.
- Detect stale product prices, tax settings, permissions and stock data.
- Do not silently overwrite server inventory with local values.
- Record conflicts and provide an authorised reconciliation workflow.
- Explain that disconnected registers cannot guarantee globally accurate stock availability without coordination.

### Hardware and future Electron wrapper
- Keep printer, scanner and cash-drawer integrations behind hardware adapter interfaces.
- The PWA should support keyboard-wedge barcode scanners and browser-based receipt printing where compatible.
- Direct USB/serial access and advanced ESC/POS functions may require a desktop bridge.
- Plan a future Electron wrapper that reuses the existing Vite frontend and backend contracts.
- Keep Electron-specific APIs out of ordinary frontend modules; expose only a small, validated preload/IPC interface if Electron is introduced.
- Apply Electron security best practices: context isolation, sandboxing, no Node integration in renderer, strict IPC allowlists and signed/reviewed updates.

### Offline acceptance tests
- Disconnect the network and verify the installed application still opens.
- Complete an allowed cash sale while offline.
- Refresh/restart the application and verify the pending transaction remains.
- Restore connectivity and verify the transaction synchronises exactly once.
- Simulate a failed sync and verify retry/recovery.
- Simulate two disconnected registers selling the same low-stock item and verify the documented conflict policy.
- Verify offline card checkout is blocked or clearly marked as unsupported unless provider-confirmed.
- Verify service-worker updates do not interrupt an in-progress checkout.

## 12B. DEPLOYMENT MODES

Support these deployment modes using the same core application and API contracts:

1. **Web application:** browser-based access for owners, managers and back-office operations.
2. **Installable PWA:** desktop-style installation for supported Windows browsers, with offline application-shell support and the approved offline POS workflow.
3. **Future Electron desktop:** optional Windows installer for deeper hardware integration and controlled local capabilities.

Do not build three separate applications. Reuse the same frontend and domain/API contracts. Treat Electron as a later packaging and hardware-integration phase, not a prerequisite for the first release.
