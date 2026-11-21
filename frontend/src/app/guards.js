import { safeNext } from '../core/router/safe-next.js';

/**
 * Route access levels (set as `access` on a route in routes.js):
 *
 *   'guest'    sign-in / sign-up. Signed-in users are sent to the dashboard.
 *   'public'   anyone; the page decides what to show (invitation links).
 *   'auth'     any signed-in user (onboarding, before they have a business).
 *   'business' signed in AND a member of at least one business (default),
 *              optionally with a `permission`.
 *
 * Guards only steer people to the right screen. The backend independently
 * rejects every request the user is not allowed to make.
 *
 * @param {{
 *   auth: import('../core/auth/auth-store.js').AuthStore,
 *   workspace: import('../core/auth/workspace-store.js').WorkspaceStore,
 * }} deps
 * @returns {(match: import('../core/router/router.js').RouteMatch) => Promise<string | undefined>}
 */
export function createRouteGuard({ auth, workspace }) {
  return async function guard(match) {
    const route = /** @type {{ access?: string, permission?: string }} */ (match.route);
    const access = route.access ?? 'business';

    await auth.whenReady();
    const signedIn = auth.getState().status === 'signed-in';
    const here = match.path + (match.query.size ? `?${match.query}` : '');

    if (access === 'public') return undefined;

    if (access === 'guest') {
      return signedIn ? (safeNext(match.query.get('next')) ?? '/') : undefined;
    }

    if (!signedIn) {
      return `/login?next=${encodeURIComponent(here)}`;
    }
    if (access === 'auth') return undefined;

    // 'business'
    await workspace.ensureLoaded();
    const state = workspace.getState();
    if (state.status === 'error') {
      return `/connection-problem?next=${encodeURIComponent(here)}`;
    }
    if (state.memberships.length === 0) {
      return '/onboarding';
    }
    if (route.permission && !workspace.can(route.permission)) {
      return '/no-access';
    }
    return undefined;
  };
}
