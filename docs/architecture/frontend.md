# Frontend architecture (Phase 1)

Vanilla JavaScript ES modules, bundled by Vite. No framework (see [ADR 0001](../decisions/0001-core-technology-stack.md) and [ADR 0003](../decisions/0003-frontend-ui-architecture.md)).

## Directory layout

```
frontend/src/
  main.js                 Entry: global CSS, startApp(), service-worker registration
  styles/                 tokens.css (design tokens), base.css (reset, typography, utilities)
  core/                   Framework-free services — no UI
    dom/h.js              Safe DOM builder (h, cx, uniqueId)
    router/router.js      History-API router
    theme/theme.js        Light/dark/system theme controller
    format/money.js       ZAR display formatting from integer cents
    api/, events/, offline/, storage/   (Phase 0)
  components/             Generic, reusable UI — no business knowledge
  app/                    Shell: bootstrap, routes, layouts, shared app chrome
    app.js                Services + router + layout switching + page lifecycle
    routes.js             Route table (lazy-loaded pages, nav metadata)
    page.js               Page contract (JSDoc types)
    layouts/              app-layout (back office), pos-layout (cashier)
    components/           Navigation, status pill, theme menu, brand, skip link
    services/             system-status store, service-worker update toast
    pages/                Coming-soon, not-found, shared page CSS
  modules/<domain>/       Feature screens; each owns its JS and CSS
```

Rule of thumb: `core` knows nothing about the DOM structure of the app, `components` know nothing about RetailOS business rules, `modules` compose both.

## Design system

All visual values come from CSS custom properties in [tokens.css](../../frontend/src/styles/tokens.css): colour, type scale, 4px spacing grid, radius, elevation, motion and z-index layers. Components must not hard-code colours or sizes.

**Theming.** `:root` holds light values; `:root[data-theme='dark']` overrides colour and shadow tokens. `data-theme` is always a *resolved* value:

1. `public/theme-init.js` runs synchronously in `<head>` before first paint and sets it from the saved preference or the OS setting, so dark-mode users never see a light flash.
2. `core/theme/theme.js` takes over at runtime: user choice (`system`/`light`/`dark`) is saved via `localPreferences`, OS changes are followed while on `system`, and `<meta name="theme-color">` is kept in sync.

The two files share the storage key `retailos:theme`; a unit test fails if they drift apart.

**Typography.** Inter (variable, self-hosted via `@fontsource-variable/inter` so it works offline) with system fallbacks. Money and counts use `tabular-nums`.

**Accessibility baseline.** Visible `:focus-visible` rings everywhere, `prefers-reduced-motion` respected globally, text contrast ≥ 4.5:1 in both themes, a skip link in every layout, and colour never the sole carrier of meaning (status badges always have text).

## Components

Each lives in `components/<name>/` with its own stylesheet, imported by the component's JS so styles ship with the code that uses them.

| Component | Factory | Notes |
| --- | --- | --- |
| Icon | `icon(name, opts)` | Lucide, explicit registry in `icon.js` (add icons there). Decorative unless `label` given. |
| Button | `createButton`, `setButtonLoading`, `setButtonDisabled` | Variants primary/secondary/subtle/ghost/danger; sizes sm–xl; renders `<a>` when `href` given. Loading state blocks double-submits. |
| Input / Select | `createInput`, `createSelect` (via `createField`) | Label always present; hint + error wired with `aria-describedby` / `aria-invalid`. Native `<select>` for touch-friendliness. |
| Dropdown | `createDropdown` | WAI-ARIA menu button; supports `menuitemradio` items. |
| Modal / Drawer | `createModal`, `createDrawer` | Native `<dialog>` + `showModal()` (focus containment, inert background). Escape/backdrop dismiss unless `dismissible: false`; focus restored on close; `open()` returns a promise of the close result. |
| Confirm | `confirmDialog` → `Promise<boolean>` | `role="alertdialog"`; Cancel focused first for `tone: 'danger'`. |
| Table | `createTable` | Built-in loading (skeleton), empty and error states; controlled sorting with `aria-sort`; horizontal scroll region on small screens. |
| Pagination | `createPagination`, `getPageItems` | Range summary + page buttons with ellipses. |
| Tabs | `createTabs` | Roving tabindex, arrow/Home/End keys, lazy panels. |
| Badge | `createBadge`, `updateBadge` | Tones neutral/accent/success/warning/danger/info. |
| Tooltip | `attachTooltip(target, text)` | Hover (delayed) + keyboard focus; fixed-position so never clipped. Supplementary only. |
| Toast | `toast.success/info/warning/error/show` | Pauses on hover/focus; `role="alert"` for errors; `duration: 0` = persistent. |
| Skeleton / loading | `createSkeleton`, `createLoadingRegion` | Decorative shapes + screen-reader "Loading…". |
| Empty / error state | `createEmptyState`, `createErrorState` | Error variant has `role="alert"` and optional retry. |
| Page header | `createPageHeader` | Focusable `<h1>` used for focus management after navigation. |

All components build DOM through `h()`, which only ever creates text nodes for strings. **Do not use `innerHTML` with dynamic data.**

In development, every component and state is shown at **`/dev/components`**. That route and its sample data are excluded from production builds by an `import.meta.env.DEV` guard (verified by an e2e test).

## Routing and page lifecycle

Routes are declared in [routes.js](../../frontend/src/app/routes.js) with `path`, `title`, `layout` (`app` or `pos`), optional `nav` metadata (sidebar section + icon) and a lazy `load()` — every screen is its own chunk.

On each navigation `app.js`:

1. Calls the previous page's cleanup function and aborts its `AbortSignal`.
2. Swaps the layout if the new route uses a different one (e.g. back office → till).
3. Renders the page into the layout's outlet.
4. Updates `document.title`, active nav state and breadcrumb, then moves focus to the page's `<h1>` (not on first load) so screen readers announce the change.

Chunk load failures (e.g. offline before a screen was ever downloaded) render an error state with a retry. Superseded navigations are dropped. `beforeEach` guards are supported by the router and will carry the Phase 2 auth checks.

### Adding a screen

```js
// modules/products/products.page.js
import { h } from '../../core/dom/h.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import './products.css';

/** @type {import('../../app/page.js').Page} */
export default {
  render(outlet, ctx) {
    outlet.append(h('div', { class: 'page' }, createPageHeader({ title: 'Products' })));
    // fetch(..., { signal: ctx.signal }) is cancelled automatically on navigation
    return () => {/* optional cleanup */};
  },
};
```

Then point the route's `load` at it: `load: () => import('../modules/products/products.page.js')`.

Every screen must provide loading, empty, error, success and disabled states (master spec §14).

## Layouts and responsiveness

- **Back office** (`app-layout`): ≥ 1200px full sidebar (user can collapse it to an icon rail, remembered per device); 768–1199px icon rail with tooltips; < 768px the sidebar is replaced by a menu button that opens navigation in a drawer.
- **Cashier** (`pos-layout`): minimal top bar (back to back office, connection status, theme) so the scanner input, product grid, cart, totals and pay action get the whole screen. Below 900px the cart summary stacks under the product area with totals and the pay button always visible.

The connection pill combines `navigator.onLine` with a `/health` check (every 60s while visible, and immediately on reconnect), because "has a network" is not the same as "can reach the server".

## Testing

- **Unit (Vitest + jsdom):** `frontend/src/**/*.test.js` — DOM builder, router, theme, money formatting, and behaviour/accessibility contracts of each interactive component. `npm run test:frontend`.
- **End-to-end (Playwright):** `tests/e2e/` — runs against the production build (`vite preview`) on desktop and mobile Chrome profiles; `/health` is stubbed. Covers navigation, focus management, deep links, 404s, theme persistence, mobile drawer, POS layout and the dev-route exclusion. `npm run test:e2e`.

Not yet covered: automated axe accessibility scans and visual regression snapshots — candidates once real data screens land.
