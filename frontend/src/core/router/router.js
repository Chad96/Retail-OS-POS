/**
 * Lightweight History-API router.
 *
 * Responsibilities: match the URL to a route, run the navigation guard, load
 * the route's page module (lazily, so each screen is its own chunk), and hand
 * the result to the app shell. The router never renders anything itself — the
 * shell owns layouts, outlets and page lifecycles.
 *
 * Route definition:
 *   {
 *     path: '/products/:productId',   // static segments and :params
 *     name: 'product-detail',
 *     load: () => import('./page.js') // resolves to { default: Page } or Page
 *     ...anything else (title, layout, nav metadata) is passed through.
 *   }
 */

/**
 * @typedef {{ path: string, name: string, load: () => Promise<unknown>, [key: string]: unknown }} RouteDefinition
 * @typedef {{ route: RouteDefinition, params: Record<string, string>, query: URLSearchParams, path: string }} RouteMatch
 * @typedef {RouteMatch & { page: unknown }} ResolvedRoute
 */

/**
 * @param {RouteDefinition[]} routes
 */
export function compileRoutes(routes) {
  return routes.map((route) => {
    /** @type {string[]} */
    const keys = [];
    const pattern = normalizePath(route.path)
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          keys.push(segment.slice(1));
          return '([^/]+)';
        }
        return escapeRegExp(segment);
      })
      .join('/');
    return { route, keys, regex: new RegExp(`^${pattern}$`) };
  });
}

/**
 * @param {ReturnType<typeof compileRoutes>} compiled
 * @param {string} pathname
 * @returns {{ route: RouteDefinition, params: Record<string, string> } | null}
 */
export function matchRoute(compiled, pathname) {
  const path = normalizePath(pathname);
  for (const { route, keys, regex } of compiled) {
    const result = regex.exec(path);
    if (!result) continue;
    /** @type {Record<string, string>} */
    const params = {};
    keys.forEach((key, index) => {
      params[key] = safeDecode(result[index + 1]);
    });
    return { route, params };
  }
  return null;
}

/** Strips trailing slashes (except root) and collapses duplicate slashes. */
export function normalizePath(path) {
  const collapsed = `/${path}`.replace(/\/{2,}/g, '/');
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
}

/**
 * @param {{
 *   routes: RouteDefinition[],
 *   notFound: RouteDefinition,
 *   beforeEach?: (match: RouteMatch) => boolean | string | void | Promise<boolean | string | void>,
 *   onNavigateStart?: (match: RouteMatch) => void,
 *   onRouteChange: (resolved: ResolvedRoute) => void | Promise<void>,
 *   onError?: (error: unknown, match: RouteMatch) => void,
 *   win?: Window,
 * }} options
 */
export function createRouter(options) {
  const win = options.win ?? window;
  const compiled = compileRoutes(options.routes);
  /** @type {ResolvedRoute | null} */
  let current = null;
  let navigationId = 0;
  let started = false;

  /** @param {URL} url */
  const resolve = async (url, redirectDepth = 0) => {
    const id = ++navigationId;
    const matched = matchRoute(compiled, url.pathname);
    /** @type {RouteMatch} */
    const match = {
      route: matched?.route ?? options.notFound,
      params: matched?.params ?? {},
      query: url.searchParams,
      path: normalizePath(url.pathname),
    };

    if (options.beforeEach) {
      const verdict = await options.beforeEach(match);
      if (id !== navigationId) return;
      if (typeof verdict === 'string') {
        if (redirectDepth > 5) throw new Error(`Redirect loop detected at ${verdict}`);
        win.history.replaceState(null, '', verdict);
        await resolve(new URL(verdict, win.location.origin), redirectDepth + 1);
        return;
      }
      if (verdict === false) return;
    }

    options.onNavigateStart?.(match);

    let page;
    try {
      const loaded = /** @type {{ default?: unknown }} */ (await match.route.load());
      page = loaded?.default ?? loaded;
    } catch (error) {
      if (id !== navigationId) return;
      options.onError?.(error, match);
      return;
    }

    // A newer navigation started while this module was loading; drop this one.
    if (id !== navigationId) return;

    current = { ...match, page };
    try {
      await options.onRouteChange(current);
    } catch (error) {
      if (!options.onError) throw error;
      options.onError(error, match);
    }
  };

  const currentUrl = () => new URL(win.location.href);

  const onPopState = () => {
    void resolve(currentUrl());
  };

  /** @param {MouseEvent} event */
  const onDocumentClick = (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const anchor = /** @type {Element | null} */ (event.target)?.closest?.('a[href]');
    if (!(anchor instanceof win.HTMLAnchorElement)) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download') || anchor.dataset.routerIgnore !== undefined) return;

    const url = new URL(anchor.href, win.location.href);
    if (url.origin !== win.location.origin) return;

    // In-page anchors (e.g. the skip link) are left to the browser.
    const samePage = url.pathname === win.location.pathname && url.search === win.location.search;
    if (samePage && url.hash) return;

    event.preventDefault();
    router.navigate(url.pathname + url.search + url.hash);
  };

  const router = {
    /** Begin listening and resolve the current URL. */
    start() {
      if (started) return Promise.resolve();
      started = true;
      win.addEventListener('popstate', onPopState);
      win.document.addEventListener('click', onDocumentClick);
      return resolve(currentUrl());
    },

    /**
     * @param {string} to
     * @param {{ replace?: boolean }} [navigateOptions]
     */
    navigate(to, navigateOptions = {}) {
      const url = new URL(to, win.location.href);
      const target = url.pathname + url.search + url.hash;
      const here = win.location.pathname + win.location.search + win.location.hash;
      if (target === here && !navigateOptions.replace) return Promise.resolve();

      if (navigateOptions.replace) win.history.replaceState(null, '', target);
      else win.history.pushState(null, '', target);
      return resolve(url);
    },

    /** Re-runs the current route (e.g. after a failed chunk load). */
    reload() {
      return resolve(currentUrl());
    },

    /** @returns {ResolvedRoute | null} */
    get current() {
      return current;
    },

    /**
     * Whether `path` should be highlighted as active for the current URL.
     * The root path only matches exactly; others also match descendants
     * (so /products stays active on /products/123).
     *
     * @param {string} path
     */
    isActive(path) {
      const target = normalizePath(path);
      const here = normalizePath(win.location.pathname);
      if (target === '/') return here === '/';
      return here === target || here.startsWith(`${target}/`);
    },

    destroy() {
      win.removeEventListener('popstate', onPopState);
      win.document.removeEventListener('click', onDocumentClick);
      started = false;
    },
  };

  return router;
}

/** @typedef {ReturnType<typeof createRouter>} Router */

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** @param {string} value */
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
