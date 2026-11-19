/**
 * Delivery roadmap shown on the dashboard while the product is being built.
 * Mirrors docs/CLAUDE_MASTER_PROMPT.md §18 — update `CURRENT_PHASE` when a
 * phase is approved and merged. Remove this panel once real dashboard
 * metrics land (Phase 8).
 */
export const CURRENT_PHASE = 1;

export const ROADMAP = [
  { phase: 0, title: 'Foundation', detail: 'Monorepo, backend, PWA shell, CI' },
  { phase: 1, title: 'Design system & app shell', detail: 'Components, routing, themes, layouts' },
  { phase: 2, title: 'Accounts & access', detail: 'Sign-in, businesses, branches, roles' },
  { phase: 3, title: 'Catalogue & inventory', detail: 'Products, barcodes, variants, stock' },
  { phase: 4, title: 'Checkout', detail: 'Cart, VAT, payments, receipts, refunds' },
  { phase: 5, title: 'Registers & cash', detail: 'Shifts, cash movements, reconciliation' },
  { phase: 6, title: 'Purchasing', detail: 'Suppliers, purchase orders, receiving' },
  { phase: 7, title: 'Customers & loyalty', detail: 'Profiles, history, rewards' },
  { phase: 8, title: 'Reports', detail: 'Sales, profit, stock and VAT reporting' },
  { phase: 9, title: 'Offline sync', detail: 'Offline sales queue and reconciliation' },
  { phase: 10, title: 'Hardware', detail: 'Scanners, printers, cash drawers' },
  { phase: 11, title: 'Production readiness', detail: 'Security, monitoring, deployment' },
];
