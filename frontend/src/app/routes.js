/**
 * Application route table.
 *
 * Every screen is lazy-loaded so each module ships as its own chunk. Screens
 * whose business functionality belongs to a later phase render an honest
 * "coming soon" page stating which phase delivers them — no mock data.
 * When a module is implemented, replace its `comingSoon(...)` loader with an
 * import of the module's real page.
 *
 * @typedef {'Overview' | 'Sell' | 'Stock' | 'Insights' | 'Administration' | 'Developer'} NavSection
 * @typedef {{
 *   path: string,
 *   name: string,
 *   title: string,
 *   layout: 'app' | 'pos',
 *   nav?: { section: NavSection, icon: import('../components/icon/icon.js').IconName },
 *   load: () => Promise<unknown>,
 * }} AppRoute
 */

/** Order of sidebar groups. */
export const NAV_SECTIONS = /** @type {NavSection[]} */ ([
  'Overview',
  'Sell',
  'Stock',
  'Insights',
  'Administration',
  'Developer',
]);

/**
 * @param {Parameters<typeof import('./pages/coming-soon.page.js').createComingSoonPage>[0]} details
 */
const comingSoon = (details) => () =>
  import('./pages/coming-soon.page.js').then((module) => module.createComingSoonPage(details));

/** @type {AppRoute[]} */
const productionRoutes = [
  {
    path: '/',
    name: 'dashboard',
    title: 'Dashboard',
    layout: 'app',
    nav: { section: 'Overview', icon: 'layout-dashboard' },
    load: () => import('../modules/dashboard/dashboard.page.js'),
  },
  {
    path: '/pos',
    name: 'pos',
    title: 'Point of Sale',
    layout: 'pos',
    nav: { section: 'Overview', icon: 'scan-barcode' },
    load: () => import('../modules/pos/pos.page.js'),
  },
  {
    path: '/sales',
    name: 'sales',
    title: 'Sales',
    layout: 'app',
    nav: { section: 'Sell', icon: 'receipt' },
    load: comingSoon({
      title: 'Sales',
      icon: 'receipt',
      phase: 4,
      summary: 'Transaction history, receipts, refunds and exchanges.',
      capabilities: [
        'Searchable history of completed sales',
        'Receipt reprints for 58mm and 80mm printers',
        'Refunds and exchanges with full audit trail',
      ],
    }),
  },
  {
    path: '/customers',
    name: 'customers',
    title: 'Customers',
    layout: 'app',
    nav: { section: 'Sell', icon: 'contact' },
    load: comingSoon({
      title: 'Customers',
      icon: 'contact',
      phase: 7,
      summary: 'Optional customer profiles, purchase history and loyalty.',
      capabilities: [
        'Customer profiles with privacy-conscious data capture (POPIA)',
        'Purchase history and notes',
        'Loyalty points and configurable rewards',
      ],
    }),
  },
  {
    path: '/registers',
    name: 'registers',
    title: 'Registers',
    layout: 'app',
    nav: { section: 'Sell', icon: 'wallet' },
    load: comingSoon({
      title: 'Registers',
      icon: 'wallet',
      phase: 5,
      summary: 'Register shifts, cash movements and end-of-day reconciliation.',
      capabilities: [
        'Open and close registers with opening floats',
        'Cash in / cash out and approved payouts',
        'Expected vs counted cash with discrepancy reasons',
      ],
    }),
  },
  {
    path: '/products',
    name: 'products',
    title: 'Products',
    layout: 'app',
    nav: { section: 'Stock', icon: 'package' },
    load: comingSoon({
      title: 'Products',
      icon: 'package',
      phase: 3,
      summary: 'Your product catalogue: categories, SKUs, barcodes and variants.',
      capabilities: [
        'Products with cost and selling prices and VAT categories',
        'Multiple barcodes per product and product variants',
        'CSV import and export, product images',
      ],
    }),
  },
  {
    path: '/inventory',
    name: 'inventory',
    title: 'Inventory',
    layout: 'app',
    nav: { section: 'Stock', icon: 'boxes' },
    load: comingSoon({
      title: 'Inventory',
      icon: 'boxes',
      phase: 3,
      summary: 'Branch-level stock with an auditable movement history.',
      capabilities: [
        'Stock levels per branch with low-stock alerts',
        'Adjustments, transfers and stocktakes',
        'Inventory valuation',
      ],
    }),
  },
  {
    path: '/suppliers',
    name: 'suppliers',
    title: 'Suppliers',
    layout: 'app',
    nav: { section: 'Stock', icon: 'truck' },
    load: comingSoon({
      title: 'Suppliers',
      icon: 'truck',
      phase: 6,
      summary: 'Supplier records and purchase history.',
      capabilities: ['Supplier contacts and terms', 'Purchase history per supplier'],
    }),
  },
  {
    path: '/purchases',
    name: 'purchases',
    title: 'Purchase orders',
    layout: 'app',
    nav: { section: 'Stock', icon: 'clipboard-list' },
    load: comingSoon({
      title: 'Purchase orders',
      icon: 'clipboard-list',
      phase: 6,
      summary: 'Purchase orders and goods receiving.',
      capabilities: [
        'Purchase orders with optional approvals',
        'Partial deliveries and goods-received notes',
        'Stock updates only once goods are received and confirmed',
      ],
    }),
  },
  {
    path: '/reports',
    name: 'reports',
    title: 'Reports',
    layout: 'app',
    nav: { section: 'Insights', icon: 'chart-column' },
    load: comingSoon({
      title: 'Reports',
      icon: 'chart-column',
      phase: 8,
      summary: 'Sales, profit, stock and tax reporting with CSV/PDF export.',
      capabilities: [
        'Daily, weekly and monthly sales; gross profit and COGS',
        'Best- and slow-moving products',
        'VAT and register reconciliation reports',
      ],
    }),
  },
  {
    path: '/employees',
    name: 'employees',
    title: 'Employees',
    layout: 'app',
    nav: { section: 'Administration', icon: 'users' },
    load: comingSoon({
      title: 'Employees',
      icon: 'users',
      phase: 2,
      summary: 'Staff accounts, roles and permissions per branch.',
      capabilities: [
        'Invite employees and assign them to branches',
        'Role-based permissions enforced on the server',
      ],
    }),
  },
  {
    path: '/settings',
    name: 'settings',
    title: 'Settings',
    layout: 'app',
    nav: { section: 'Administration', icon: 'settings' },
    load: () => import('../modules/settings/settings.page.js'),
  },
];

/**
 * Developer-only routes. Guarded by `import.meta.env.DEV`, so Vite removes
 * them — and the demo data they contain — from production builds.
 *
 * @type {AppRoute[]}
 */
const developerRoutes = import.meta.env.DEV
  ? [
      {
        path: '/dev/components',
        name: 'dev-components',
        title: 'Component library',
        layout: 'app',
        nav: { section: 'Developer', icon: 'component' },
        load: () => import('../modules/dev/component-gallery.page.js'),
      },
    ]
  : [];

export const routes = [...productionRoutes, ...developerRoutes];

/** @type {AppRoute} */
export const notFoundRoute = {
  path: '*',
  name: 'not-found',
  title: 'Page not found',
  layout: 'app',
  load: () => import('./pages/not-found.page.js'),
};
