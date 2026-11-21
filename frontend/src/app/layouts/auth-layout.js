import { h } from '../../core/dom/h.js';
import { createBrand } from '../components/brand.js';
import { createSkipLink } from '../components/skip-link.js';
import { createThemeMenu } from '../components/theme-menu.js';
import './auth-layout.css';

/**
 * Minimal centred layout for screens shown before someone has a workspace:
 * sign-in, sign-up, onboarding and invitation links.
 *
 * @param {{ services: import('../page.js').AppServices }} options
 */
export function createAuthLayout({ services }) {
  const themeMenu = createThemeMenu(services.theme);
  const outlet = h('main', { class: 'auth-outlet', id: 'main', tabindex: '-1' });

  const el = h(
    'div',
    { class: 'auth-layout' },
    createSkipLink(outlet),
    h(
      'header',
      { class: 'auth-layout__top' },
      createBrand({ asLink: false }),
      h('div', { class: 'auth-layout__actions' }, themeMenu.el),
    ),
    outlet,
    h('footer', { class: 'auth-layout__footer' }, 'RetailOS POS'),
  );

  return {
    el,
    outlet,
    update() {},
    destroy() {
      themeMenu.destroy();
    },
  };
}
