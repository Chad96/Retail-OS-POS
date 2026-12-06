import { h } from '../core/dom/h.js';
import { createRouter } from '../core/router/router.js';
import { createThemeController } from '../core/theme/theme.js';
import { initConnectivityWatcher } from '../core/events/connectivity.js';
import { createErrorState } from '../components/feedback/empty-state.js';
import { configureApi } from '../core/api/client.js';
import { createRouteProgress } from './components/route-progress.js';
import { createRouteGuard } from './guards.js';
import { createAppLayout } from './layouts/app-layout.js';
import { createAuthLayout } from './layouts/auth-layout.js';
import { createPosLayout } from './layouts/pos-layout.js';
import { createSystemStatus } from './services/system-status.js';
import { notFoundRoute, routes } from './routes.js';
import './pages/pages.css';

const APP_NAME = 'RetailOS POS';

const LAYOUTS = {
  app: createAppLayout,
  pos: createPosLayout,
  auth: createAuthLayout,
};

/**
 * Boots the application: services, router, layouts and page lifecycle.
 *
 * Page lifecycle on every navigation:
 *   1. previous page's cleanup runs and its AbortSignal fires
 *   2. the layout is swapped if the new route uses a different one
 *   3. the new page renders into the (emptied) outlet
 *   4. focus moves to the new page's <h1> (skipped on first load) so screen
 *      readers announce the new page
 *
 * @param {HTMLElement} root
 * @param {{
 *   getHealth: () => Promise<{ uptimeSeconds: number }>,
 *   auth: import('../core/auth/auth-store.js').AuthStore,
 *   workspace: import('../core/auth/workspace-store.js').WorkspaceStore,
 *   offline: import('../core/offline/offline-service.js').OfflineService,
 * }} deps
 */
export function startApp(root, deps) {
  const { auth, workspace, offline } = deps;
  const theme = createThemeController();
  const status = createSystemStatus({
    getHealth: deps.getHealth,
    initialOnline: initConnectivityWatcher(),
  });
  status.start();

  /** @type {import('./page.js').AppServices} */
  const services = { theme, status, auth, workspace, offline };

  // API calls carry the session token; the active business is only a request
  // that the server verifies. A 401 means the session is gone: sign out.
  configureApi({
    getAccessToken: () => auth.getAccessToken(),
    getBusinessId: () => workspace.getState().activeBusinessId,
    onUnauthorized: () => void auth.signOut(),
  });

  // Offline data follows the signed-in person and business; it needs the API configured above.
  offline.start();

  const progress = createRouteProgress();
  document.body.append(progress.el);

  /** @type {{ name: string, instance: ReturnType<typeof createAppLayout> } | null} */
  let layout = null;
  /** @type {(() => void) | null} */
  let pageCleanup = null;
  /** @type {AbortController | null} */
  let pageAbort = null;
  let isFirstRender = true;

  const teardownPage = () => {
    pageAbort?.abort();
    pageAbort = null;
    try {
      pageCleanup?.();
    } catch (error) {
      console.error('Page cleanup failed:', error);
    }
    pageCleanup = null;
  };

  /** @param {string} name */
  const ensureLayout = (name) => {
    const layoutName = name in LAYOUTS ? name : 'app';
    if (layout?.name === layoutName) return layout.instance;
    layout?.instance.destroy();
    const instance = LAYOUTS[/** @type {keyof typeof LAYOUTS} */ (layoutName)]({
      router,
      services,
    });
    root.replaceChildren(instance.el);
    layout = { name: layoutName, instance };
    return instance;
  };

  /** @param {import('../core/router/router.js').RouteMatch} match */
  const prepareOutlet = (match) => {
    progress.done();
    teardownPage();
    const route = /** @type {import('./routes.js').AppRoute} */ (match.route);
    const instance = ensureLayout(route.layout);
    instance.update(match);
    instance.outlet.replaceChildren();
    document.title = `${route.title} · ${APP_NAME}`;
    return instance.outlet;
  };

  /** @param {HTMLElement} outlet */
  const afterRender = (outlet) => {
    if (!isFirstRender) {
      const heading = outlet.querySelector('[data-page-heading]');
      (heading instanceof HTMLElement ? heading : outlet).focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    }
    isFirstRender = false;
  };

  const router = createRouter({
    routes,
    notFound: notFoundRoute,
    beforeEach: createRouteGuard({ auth, workspace }),
    onNavigateStart: () => progress.start(),

    async onRouteChange(resolved) {
      const outlet = prepareOutlet(resolved);
      pageAbort = new AbortController();
      const page = /** @type {import('./page.js').Page} */ (resolved.page);
      const cleanup = await page.render(outlet, {
        params: resolved.params,
        query: resolved.query,
        path: resolved.path,
        signal: pageAbort.signal,
        router,
        services,
      });
      // A page may redirect while rendering. If a newer navigation took over,
      // this page is already torn down: run its cleanup now, don't register it.
      if (router.current !== resolved) {
        if (typeof cleanup === 'function') cleanup();
        return;
      }
      if (typeof cleanup === 'function') pageCleanup = cleanup;
      afterRender(outlet);
    },

    onError(error, match) {
      console.error(`Failed to load route "${match.path}":`, error);
      const outlet = prepareOutlet(match);
      outlet.append(
        h(
          'div',
          { class: 'page page--centered' },
          createErrorState({
            title: 'This screen could not be loaded',
            description: navigator.onLine
              ? 'Something went wrong while opening this screen. Try again, or reload the app.'
              : 'You appear to be offline and this screen has not been downloaded to this device yet.',
            onRetry: () => void router.reload(),
          }),
        ),
      );
      afterRender(outlet);
    },
  });

  // Session changes: forget the previous user's workspace and, when someone
  // signs out (or the session expires) while using the app, return to sign-in.
  /** @type {string | null} */
  let lastUserId = null;
  let wasSignedIn = false;
  auth.subscribe((state) => {
    const userId = state.user?.id ?? null;
    if (userId !== lastUserId) workspace.clear();
    lastUserId = userId;

    if (state.status === 'signed-in') {
      wasSignedIn = true;
    } else if (state.status === 'signed-out' && wasSignedIn) {
      wasSignedIn = false;
      void router.navigate('/login', { replace: true });
    }
  });

  void router.start();
  return { router, services };
}
