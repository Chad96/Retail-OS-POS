import { describe, expect, it, vi } from 'vitest';
import { createRouteGuard } from './guards.js';

/**
 * @param {{
 *   signedIn?: boolean,
 *   memberships?: unknown[],
 *   permissions?: string[],
 *   workspaceStatus?: 'ready' | 'error',
 * }} [options]
 */
function setup({
  signedIn = true,
  memberships = [{}],
  permissions = [],
  workspaceStatus = 'ready',
} = {}) {
  const auth = {
    whenReady: vi.fn(async () => {}),
    getState: () => ({ status: signedIn ? 'signed-in' : 'signed-out', user: null }),
  };
  const workspace = {
    ensureLoaded: vi.fn(async () => {}),
    getState: () => ({ status: workspaceStatus, memberships }),
    can: (permission) => permissions.includes(permission),
  };
  const guard = createRouteGuard({
    auth: /** @type {any} */ (auth),
    workspace: /** @type {any} */ (workspace),
  });
  const match = (route = {}, path = '/employees', search = '') => ({
    route,
    path,
    params: {},
    query: new URLSearchParams(search),
  });
  return { guard, match, auth, workspace };
}

describe('route guard', () => {
  describe('signed out', () => {
    it('sends protected screens to sign-in and remembers where the person was going', async () => {
      const { guard, match } = setup({ signedIn: false });
      expect(await guard(match({}, '/employees', 'tab=team'))).toBe(
        `/login?next=${encodeURIComponent('/employees?tab=team')}`,
      );
      expect(await guard(match({ access: 'auth' }, '/onboarding'))).toBe(
        `/login?next=${encodeURIComponent('/onboarding')}`,
      );
    });

    it('lets people reach guest and public screens', async () => {
      const { guard, match } = setup({ signedIn: false });
      expect(await guard(match({ access: 'guest' }, '/login'))).toBeUndefined();
      expect(await guard(match({ access: 'public' }, '/accept-invite'))).toBeUndefined();
    });

    it('waits for the stored session to be read before deciding', async () => {
      const { guard, match, auth } = setup({ signedIn: false });
      await guard(match());
      expect(auth.whenReady).toHaveBeenCalled();
    });
  });

  describe('signed in', () => {
    it('bounces guest screens to the dashboard, or to a safe ?next target', async () => {
      const { guard, match } = setup();
      expect(await guard(match({ access: 'guest' }, '/login'))).toBe('/');
      expect(await guard(match({ access: 'guest' }, '/login', 'next=/employees'))).toBe(
        '/employees',
      );
    });

    it('never follows an unsafe ?next after signing in', async () => {
      const { guard, match } = setup();
      for (const next of ['https://evil.example', '//evil.example', 'javascript:alert(1)']) {
        expect(
          await guard(match({ access: 'guest' }, '/login', `next=${encodeURIComponent(next)}`)),
        ).toBe('/');
      }
    });

    it('lets anyone signed in reach "auth" screens without loading a workspace', async () => {
      const { guard, match, workspace } = setup({ memberships: [] });
      expect(await guard(match({ access: 'auth' }, '/onboarding'))).toBeUndefined();
      expect(workspace.ensureLoaded).not.toHaveBeenCalled();
    });

    it('sends people without any business to onboarding', async () => {
      const { guard, match } = setup({ memberships: [] });
      expect(await guard(match({}, '/employees'))).toBe('/onboarding');
    });

    it('shows a connection problem screen when the workspace could not load', async () => {
      const { guard, match } = setup({ workspaceStatus: 'error' });
      expect(await guard(match({}, '/employees'))).toBe(
        `/connection-problem?next=${encodeURIComponent('/employees')}`,
      );
    });

    it('enforces a route’s permission for the active business', async () => {
      const { guard, match } = setup({ permissions: ['business.view'] });
      expect(await guard(match({ permission: 'employees.view' }))).toBe('/no-access');
      expect(await guard(match({ permission: 'business.view' }))).toBeUndefined();
      expect(await guard(match({}))).toBeUndefined();
    });
  });
});
