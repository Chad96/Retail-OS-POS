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
 *   layout: 'app' | 'pos' | 'auth',
 *   access?: 'guest' | 'public' | 'auth' | 'business',
 *   permission?: string,
 *   nav?: { section: NavSection, icon: import('../components/icon/icon.js').IconName },
 *   load: () => Promise<unknown>,
 * }} AppRoute
 *
 * `access` (default 'business') and `permission` steer people to the right
 * screen - see guards.js. They are not security: the server authorises every
 * request independently.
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
 * An honest "arrives in Phase N" screen for a route whose phase is not built yet. Every route is
 * built now, so none uses it; it stays for the next unbuilt screen.
 *
 * @param {Parameters<typeof import('./pages/coming-soon.page.js').createComingSoonPage>[0]} details
 */
export const comingSoon = (details) => () =>
  import('./pages/coming-soon.page.js').then((module) => module.createComingSoonPage(details));

/** Screens shown before someone has a workspace. */
/** @type {AppRoute[]} */
const accountRoutes = [
  {
    path: '/login',
    name: 'login',
    title: 'Sign in',
    layout: 'auth',
    access: 'guest',
    load: () => import('../modules/auth/login.page.js'),
  },
  {
    path: '/signup',
    name: 'signup',
    title: 'Create account',
    layout: 'auth',
    access: 'guest',
    load: () => import('../modules/auth/signup.page.js'),
  },
  {
    path: '/accept-invite',
    name: 'accept-invite',
    title: 'Join a business',
    layout: 'auth',
    access: 'public',
    load: () => import('../modules/invitations/accept-invite.page.js'),
  },
  {
    path: '/onboarding',
    name: 'onboarding',
    title: 'Set up your business',
    layout: 'auth',
    access: 'auth',
    load: () => import('../modules/onboarding/onboarding.page.js'),
  },
  {
    path: '/connection-problem',
    name: 'connection-problem',
    title: 'Connection problem',
    layout: 'auth',
    access: 'auth',
    load: () => import('./pages/connection-problem.page.js'),
  },
  {
    path: '/no-access',
    name: 'no-access',
    title: 'No access',
    layout: 'app',
    load: () => import('./pages/no-access.page.js'),
  },
];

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
    permission: 'sales.create',
    nav: { section: 'Overview', icon: 'scan-barcode' },
    load: () => import('../modules/pos/pos.page.js'),
  },
  {
    path: '/sales',
    name: 'sales',
    title: 'Sales',
    layout: 'app',
    permission: 'sales.view',
    nav: { section: 'Sell', icon: 'receipt' },
    load: () => import('../modules/sales/sales.page.js'),
  },
  {
    path: '/customers',
    name: 'customers',
    title: 'Customers',
    layout: 'app',
    permission: 'customers.view',
    nav: { section: 'Sell', icon: 'contact' },
    load: () => import('../modules/customers/customers.page.js'),
  },
  {
    path: '/customers/loyalty',
    name: 'loyalty',
    title: 'Loyalty programme',
    layout: 'app',
    permission: 'loyalty.manage',
    load: () => import('../modules/customers/loyalty.page.js'),
  },
  {
    path: '/customers/:customerId',
    name: 'customer',
    title: 'Customer',
    layout: 'app',
    permission: 'customers.view',
    load: () => import('../modules/customers/customer.page.js'),
  },
  {
    path: '/registers',
    name: 'registers',
    title: 'Registers',
    layout: 'app',
    permission: 'registers.view',
    nav: { section: 'Sell', icon: 'wallet' },
    load: () => import('../modules/registers/registers.page.js'),
  },
  {
    path: '/products',
    name: 'products',
    title: 'Products',
    layout: 'app',
    permission: 'products.view',
    nav: { section: 'Stock', icon: 'package' },
    load: () => import('../modules/products/products.page.js'),
  },
  {
    path: '/products/:productId',
    name: 'product-detail',
    title: 'Product',
    layout: 'app',
    permission: 'products.view',
    load: () => import('../modules/products/product-detail.page.js'),
  },
  {
    path: '/inventory',
    name: 'inventory',
    title: 'Inventory',
    layout: 'app',
    permission: 'inventory.view',
    nav: { section: 'Stock', icon: 'boxes' },
    load: () => import('../modules/inventory/inventory.page.js'),
  },
  {
    path: '/inventory/transfers',
    name: 'transfers',
    title: 'Transfers',
    layout: 'app',
    permission: 'inventory.view',
    load: () => import('../modules/inventory/transfers.page.js'),
  },
  {
    path: '/inventory/transfers/:transferId',
    name: 'transfer-detail',
    title: 'Transfer',
    layout: 'app',
    permission: 'inventory.view',
    load: () => import('../modules/inventory/transfer-detail.page.js'),
  },
  {
    path: '/inventory/stocktakes',
    name: 'stocktakes',
    title: 'Stocktakes',
    layout: 'app',
    permission: 'inventory.view',
    load: () => import('../modules/inventory/stocktakes.page.js'),
  },
  {
    path: '/inventory/stocktakes/:stocktakeId',
    name: 'stocktake-detail',
    title: 'Stocktake',
    layout: 'app',
    permission: 'inventory.view',
    load: () => import('../modules/inventory/stocktake-detail.page.js'),
  },
  {
    path: '/suppliers',
    name: 'suppliers',
    title: 'Suppliers',
    layout: 'app',
    permission: 'purchases.view',
    nav: { section: 'Stock', icon: 'truck' },
    load: () => import('../modules/suppliers/suppliers.page.js'),
  },
  {
    path: '/purchases',
    name: 'purchases',
    title: 'Purchase orders',
    layout: 'app',
    permission: 'purchases.view',
    nav: { section: 'Stock', icon: 'clipboard-list' },
    load: () => import('../modules/purchases/purchases.page.js'),
  },
  // "new" comes before the parameter route, so it is not read as an order's id.
  {
    path: '/purchases/new',
    name: 'purchase-order-new',
    title: 'New purchase order',
    layout: 'app',
    permission: 'purchases.manage',
    load: () => import('../modules/purchases/purchase-order.page.js'),
  },
  {
    path: '/purchases/:purchaseOrderId',
    name: 'purchase-order',
    title: 'Purchase order',
    layout: 'app',
    permission: 'purchases.view',
    load: () => import('../modules/purchases/purchase-order.page.js'),
  },
  {
    path: '/purchases/:purchaseOrderId/receive',
    name: 'goods-receipt-new',
    title: 'Receive goods',
    layout: 'app',
    permission: 'purchases.receive',
    load: () => import('../modules/purchases/receipt.page.js'),
  },
  {
    path: '/purchases/:purchaseOrderId/receive/:receiptId',
    name: 'goods-receipt',
    title: 'Goods received',
    layout: 'app',
    permission: 'purchases.view',
    load: () => import('../modules/purchases/receipt.page.js'),
  },
  {
    path: '/offline-review',
    name: 'offline-review',
    title: 'Offline sale review',
    layout: 'app',
    permission: 'offline.review',
    nav: { section: 'Sell', icon: 'wifi-off' },
    load: () => import('../modules/offline/offline-review.page.js'),
  },
  {
    path: '/offline-sales',
    name: 'offline-sales',
    title: 'Offline sales',
    layout: 'app',
    permission: 'sales.create',
    load: () => import('../modules/offline/offline-sales.page.js'),
  },
  {
    path: '/reports',
    name: 'reports',
    title: 'Reports',
    layout: 'app',
    permission: 'reports.view',
    nav: { section: 'Insights', icon: 'chart-column' },
    load: () => import('../modules/reports/reports.page.js'),
  },
  {
    path: '/reports/stock',
    name: 'reports-stock',
    title: 'Stock value',
    layout: 'app',
    permission: 'reports.view',
    load: () => import('../modules/reports/stock-report.page.js'),
  },
  {
    path: '/reports/vat',
    name: 'reports-vat',
    title: 'VAT report',
    layout: 'app',
    permission: 'reports.view',
    load: () => import('../modules/reports/vat-report.page.js'),
  },
  {
    path: '/reports/registers',
    name: 'reports-registers',
    title: 'Register reconciliation',
    layout: 'app',
    permission: 'reports.view',
    load: () => import('../modules/reports/registers-report.page.js'),
  },
  {
    path: '/employees',
    name: 'employees',
    title: 'Employees',
    layout: 'app',
    permission: 'employees.view',
    nav: { section: 'Administration', icon: 'users' },
    load: () => import('../modules/employees/employees.page.js'),
  },
  {
    path: '/branches',
    name: 'branches',
    title: 'Branches',
    layout: 'app',
    permission: 'branches.view',
    nav: { section: 'Administration', icon: 'store' },
    load: () => import('../modules/branches/branches.page.js'),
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

export const routes = [...accountRoutes, ...productionRoutes, ...developerRoutes];

/** @type {AppRoute} */
export const notFoundRoute = {
  path: '*',
  name: 'not-found',
  title: 'Page not found',
  layout: 'app',
  load: () => import('./pages/not-found.page.js'),
};
