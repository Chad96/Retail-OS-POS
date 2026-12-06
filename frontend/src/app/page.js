/**
 * Page contract shared by every routed screen (types only).
 *
 * A route's `load()` resolves to a Page (or a module whose default export is
 * a Page). The app shell calls `render` with an empty outlet element and a
 * context. `render` may return a cleanup function, which the shell calls
 * when the user navigates away; `ctx.signal` is aborted at the same moment,
 * so pending fetches can be cancelled with `fetch(url, { signal })`.
 *
 * Pages must not touch DOM outside their outlet (layouts own the chrome).
 *
 * @typedef {{
 *   params: Record<string, string>,
 *   query: URLSearchParams,
 *   path: string,
 *   signal: AbortSignal,
 *   router: import('../core/router/router.js').Router,
 *   services: AppServices,
 * }} PageContext
 *
 * @typedef {{
 *   theme: import('../core/theme/theme.js').ThemeController,
 *   status: import('./services/system-status.js').SystemStatusStore,
 *   auth: import('../core/auth/auth-store.js').AuthStore,
 *   workspace: import('../core/auth/workspace-store.js').WorkspaceStore,
 *   offline: import('../core/offline/offline-service.js').OfflineService,
 * }} AppServices
 *
 * @typedef {{
 *   render: (outlet: HTMLElement, ctx: PageContext) => void | (() => void) | Promise<void | (() => void)>,
 * }} Page
 */

export {};
