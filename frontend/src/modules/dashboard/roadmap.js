/**
 * Delivery roadmap shown on the dashboard while the product is being built.
 * Mirrors docs/CLAUDE_MASTER_PROMPT.md §18 — update `CURRENT_PHASE` when a
 * phase is approved and merged. Remove this panel once real dashboard
 * metrics land (Phase 8).
 *
 * Every phase before `CURRENT_PHASE` is shown as complete; `CURRENT_PHASE` is
 * shown as in progress, or with its own `badge` (for example "In review" when
 * it is built and waiting to be merged, or "Up next" when the last phase is
 * done and this one has not been started).
 */
export const CURRENT_PHASE = 10;

export const ROADMAP = [
  { phase: 0, title: 'Foundation', detail: 'Monorepo, backend, PWA shell, CI' },
  { phase: 1, title: 'Design system & app shell', detail: 'Components, routing, themes, layouts' },
  { phase: 2, title: 'Accounts & access', detail: 'Sign-in, businesses, branches, roles' },
  { phase: 3, title: 'Catalogue & inventory', detail: 'Products, barcodes, variants, stock' },
  {
    phase: 4,
    title: 'Checkout',
    detail: 'Till, VAT, payments, receipts, sales history, parked sales, refunds, exchanges',
  },
  {
    phase: 5,
    title: 'Registers & cash',
    detail: 'Registers, shifts, cash in and out, review, end-of-day report',
  },
  {
    phase: 6,
    title: 'Purchasing',
    detail: 'Suppliers, purchase orders, receiving goods, cost history',
  },
  {
    phase: 7,
    title: 'Customers & loyalty',
    detail: 'Customer profiles, history, loyalty points and rewards',
  },
  {
    phase: 8,
    title: 'Reports',
    detail: 'Sales and profit, stock value, VAT and register reconciliation, CSV and print',
  },
  {
    phase: 9,
    title: 'Offline sync',
    detail: 'Offline catalogue, offline cash sales, sync queue and manager review',
  },
  {
    phase: 10,
    title: 'Hardware',
    detail: 'Scanners, printers, cash drawers',
    badge: 'Up next',
  },
  { phase: 11, title: 'Production readiness', detail: 'Security, monitoring, deployment' },
];
