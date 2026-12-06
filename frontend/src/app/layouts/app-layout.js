import { h } from '../../core/dom/h.js';
import { localPreferences } from '../../core/storage/local-preferences.js';
import { createButton } from '../../components/button/button.js';
import { icon } from '../../components/icon/icon.js';
import { createDrawer } from '../../components/overlay/drawer.js';
import { createBrand } from '../components/brand.js';
import { createBranchSwitcher } from '../components/branch-switcher.js';
import { createNavigation } from '../components/navigation.js';
import { createSkipLink } from '../components/skip-link.js';
import { createStatusIndicator } from '../components/status-indicator.js';
import { createSyncIndicator } from '../components/sync-indicator.js';
import { createThemeMenu } from '../components/theme-menu.js';
import { createUserMenu } from '../components/user-menu.js';
import { routes } from '../routes.js';
import './app-layout.css';

const COLLAPSED_KEY = 'sidebar-collapsed';

/**
 * Back-office layout: sidebar navigation, top bar and the page outlet.
 *
 * Responsive behaviour (see app-layout.css):
 *   ≥ 1200px   full sidebar; user can collapse it to an icon rail
 *   768–1199   icon rail (labels via tooltips)
 *   < 768px    no sidebar; a menu button opens navigation in a drawer
 *
 * @param {{ router: import('../../core/router/router.js').Router, services: import('../page.js').AppServices }} options
 */
export function createAppLayout({ router, services }) {
  const sidebar = h('aside', {
    class: 'sidebar',
    dataset: { collapsed: String(Boolean(localPreferences.get(COLLAPSED_KEY))) },
  });

  const isRail = () => sidebar.getBoundingClientRect().width < 120;

  // Only list screens the user's role can open. This tidies the menu; the route
  // guard and the server are what actually enforce access.
  const isVisible = (/** @type {import('../routes.js').AppRoute} */ route) =>
    !route.permission || services.workspace.can(route.permission);

  const sidebarNav = createNavigation({
    routes,
    router,
    label: 'Primary',
    isVisible,
    showTooltips: isRail,
  });
  const mobileNav = createNavigation({ routes, router, label: 'Primary (mobile)', isVisible });

  // The role can change (switching business, a manager editing your role).
  const unsubscribeWorkspace = services.workspace.subscribe(() => {
    sidebarNav.render();
    mobileNav.render();
  });

  const collapseButton = createButton({
    label: 'Collapse sidebar',
    icon: 'panel-left-close',
    iconOnly: true,
    variant: 'ghost',
    size: 'sm',
    className: 'sidebar__collapse',
    onClick: () => setCollapsed(sidebar.dataset.collapsed !== 'true'),
  });

  /** @param {boolean} collapsed */
  const setCollapsed = (collapsed) => {
    sidebar.dataset.collapsed = String(collapsed);
    localPreferences.set(COLLAPSED_KEY, collapsed);
    const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseButton.setAttribute('aria-label', label);
    collapseButton.setAttribute('title', label);
    collapseButton
      .querySelector('.btn__icon')
      ?.replaceChildren(icon(collapsed ? 'panel-left-open' : 'panel-left-close', { size: 15 }));
  };
  setCollapsed(sidebar.dataset.collapsed === 'true');

  sidebar.append(
    h('div', { class: 'sidebar__header' }, createBrand()),
    h('div', { class: 'sidebar__scroll' }, sidebarNav.el),
    h('div', { class: 'sidebar__footer' }, collapseButton),
  );

  const mobileDrawer = createDrawer({
    title: 'Menu',
    side: 'left',
    width: '18rem',
    className: 'mobile-nav',
    content: mobileNav.el,
  });

  const menuButton = createButton({
    label: 'Open navigation',
    icon: 'menu',
    iconOnly: true,
    variant: 'ghost',
    className: 'topbar__menu',
    onClick: () => {
      mobileNav.update();
      void mobileDrawer.open();
    },
  });

  const breadcrumb = h('nav', { class: 'topbar__breadcrumb', 'aria-label': 'Breadcrumb' });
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

  const topbar = h(
    'header',
    { class: 'topbar' },
    menuButton,
    h('div', { class: 'topbar__brand-mobile' }, createBrand({ compact: true })),
    breadcrumb,
    h(
      'div',
      { class: 'topbar__actions' },
      syncIndicator.el,
      statusIndicator.el,
      branchSwitcher.el,
      themeMenu.el,
      userMenu.el,
    ),
  );

  const outlet = h('main', { class: 'app-outlet', id: 'main', tabindex: '-1' });

  const el = h(
    'div',
    { class: 'app-layout' },
    createSkipLink(outlet),
    sidebar,
    h('div', { class: 'app-main' }, topbar, outlet),
  );

  return {
    el,
    outlet,
    /** @param {import('../../core/router/router.js').RouteMatch} match */
    update(match) {
      sidebarNav.update();
      mobileNav.update();
      mobileDrawer.close();

      const route = /** @type {import('../routes.js').AppRoute} */ (match.route);
      breadcrumb.replaceChildren(
        h(
          'ol',
          null,
          route.nav?.section
            ? [
                h('li', { class: 'topbar__crumb-section' }, route.nav.section),
                h(
                  'li',
                  { class: 'topbar__crumb-sep', 'aria-hidden': 'true' },
                  icon('chevron-right', { size: 14 }),
                ),
              ]
            : null,
          h('li', { 'aria-current': 'page' }, route.title),
        ),
      );
    },
    destroy() {
      unsubscribeWorkspace();
      sidebarNav.destroy();
      mobileNav.destroy();
      mobileDrawer.destroy();
      syncIndicator.destroy();
      statusIndicator.destroy();
      branchSwitcher.destroy();
      themeMenu.destroy();
      userMenu.destroy();
    },
  };
}
