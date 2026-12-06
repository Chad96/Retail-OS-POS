import { h } from '../../core/dom/h.js';
import { createButton } from '../../components/button/button.js';
import { createBrand } from '../components/brand.js';
import { createBranchSwitcher } from '../components/branch-switcher.js';
import { createSkipLink } from '../components/skip-link.js';
import { createStatusIndicator } from '../components/status-indicator.js';
import { createSyncIndicator } from '../components/sync-indicator.js';
import { createThemeMenu } from '../components/theme-menu.js';
import { createUserMenu } from '../components/user-menu.js';
import './pos-layout.css';

/**
 * Cashier layout: minimal chrome so the scanner input, product grid, cart
 * and payment action get the whole screen (master spec §14). The only
 * navigation is a way back to the back office.
 *
 * @param {{ router: import('../../core/router/router.js').Router, services: import('../page.js').AppServices }} options
 */
export function createPosLayout({ router, services }) {
  const statusIndicator = createStatusIndicator(services.status);
  const syncIndicator = createSyncIndicator(services.offline);
  const branchSwitcher = createBranchSwitcher(services.workspace);
  const themeMenu = createThemeMenu(services.theme);
  const userMenu = createUserMenu({
    auth: services.auth,
    workspace: services.workspace,
    offline: services.offline,
    router,
  });
  const outlet = h('main', { class: 'pos-outlet', id: 'main', tabindex: '-1' });

  const el = h(
    'div',
    { class: 'pos-layout' },
    createSkipLink(outlet, 'Skip to till'),
    h(
      'header',
      { class: 'pos-topbar' },
      createButton({
        label: 'Back office',
        href: '/',
        icon: 'arrow-left',
        variant: 'ghost',
        size: 'sm',
      }),
      h('span', { class: 'pos-topbar__divider', 'aria-hidden': 'true' }),
      createBrand({ asLink: false }),
      h(
        'div',
        { class: 'pos-topbar__actions' },
        syncIndicator.el,
        statusIndicator.el,
        branchSwitcher.el,
        themeMenu.el,
        userMenu.el,
      ),
    ),
    outlet,
  );

  return {
    el,
    outlet,
    update() {},
    destroy() {
      syncIndicator.destroy();
      statusIndicator.destroy();
      branchSwitcher.destroy();
      themeMenu.destroy();
      userMenu.destroy();
    },
  };
}
