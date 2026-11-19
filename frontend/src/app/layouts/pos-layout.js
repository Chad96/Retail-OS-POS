import { h } from '../../core/dom/h.js';
import { createButton } from '../../components/button/button.js';
import { createBrand } from '../components/brand.js';
import { createSkipLink } from '../components/skip-link.js';
import { createStatusIndicator } from '../components/status-indicator.js';
import { createThemeMenu } from '../components/theme-menu.js';
import './pos-layout.css';

/**
 * Cashier layout: minimal chrome so the scanner input, product grid, cart
 * and payment action get the whole screen (master spec §14). The only
 * navigation is a way back to the back office.
 *
 * @param {{ router: import('../../core/router/router.js').Router, services: import('../page.js').AppServices }} options
 */
export function createPosLayout({ services }) {
  const statusIndicator = createStatusIndicator(services.status);
  const themeMenu = createThemeMenu(services.theme);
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
      h('div', { class: 'pos-topbar__actions' }, statusIndicator.el, themeMenu.el),
    ),
    outlet,
  );

  return {
    el,
    outlet,
    update() {},
    destroy() {
      statusIndicator.destroy();
      themeMenu.destroy();
    },
  };
}
