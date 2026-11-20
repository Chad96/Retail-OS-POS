import { h } from '../../core/dom/h.js';
import { createDropdown } from '../../components/dropdown/dropdown.js';
import './user-menu.css';

/** @param {string} name */
export function initialsOf(name) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/**
 * Account menu in the top bar: who you are and your role, switching between
 * businesses (when you belong to several), adding another business, and
 * signing out.
 *
 * @param {{
 *   auth: import('../../core/auth/auth-store.js').AuthStore,
 *   workspace: import('../../core/auth/workspace-store.js').WorkspaceStore,
 *   router: import('../../core/router/router.js').Router,
 * }} deps
 */
export function createUserMenu({ auth, workspace, router }) {
  const avatar = h('span', { class: 'user-menu__avatar', 'aria-hidden': 'true' }, '?');
  const trigger = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      { type: 'button', class: 'user-menu__trigger', 'aria-label': 'Account menu' },
      avatar,
    )
  );

  const identity = () => {
    const profile = workspace.getState().profile;
    const user = auth.getState().user;
    const name = profile?.fullName || user?.fullName || '';
    const email = profile?.email ?? user?.email ?? '';
    return { name, email };
  };

  const syncAvatar = () => {
    const { name, email } = identity();
    avatar.textContent = initialsOf(name || email);
  };

  const dropdown = createDropdown({
    trigger,
    align: 'end',
    label: 'Account',
    items: () => {
      const { name, email } = identity();
      const state = workspace.getState();
      const membership = workspace.getActiveMembership();

      /** @type {import('../../components/dropdown/dropdown.js').DropdownEntry[]} */
      const entries = [{ heading: name || email || 'Signed in' }];
      if (name && email) entries.push({ heading: email });
      if (membership) {
        entries.push({ heading: `${membership.role.name} at ${membership.businessName}` });
      }

      if (state.memberships.length > 1) {
        entries.push('separator', { heading: 'Switch business' });
        for (const m of state.memberships) {
          entries.push({
            label: m.businessName,
            icon: 'store',
            checked: m.businessId === state.activeBusinessId,
            onSelect: async () => {
              await workspace.setActiveBusiness(m.businessId);
              await router.reload();
            },
          });
        }
      }

      entries.push(
        'separator',
        {
          label: 'Add another business',
          icon: 'plus',
          onSelect: () => void router.navigate('/onboarding?new=1'),
        },
        { label: 'Sign out', icon: 'log-out', onSelect: () => void auth.signOut() },
      );
      return entries;
    },
  });

  syncAvatar();
  const unsubscribeWorkspace = workspace.subscribe(syncAvatar);
  const unsubscribeAuth = auth.subscribe(syncAvatar);

  return {
    el: dropdown.el,
    destroy() {
      unsubscribeWorkspace();
      unsubscribeAuth();
      dropdown.destroy();
    },
  };
}
