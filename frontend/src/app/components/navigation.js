import { h } from '../../core/dom/h.js';
import { icon } from '../../components/icon/icon.js';
import { attachTooltip } from '../../components/tooltip/tooltip.js';
import { NAV_SECTIONS } from '../routes.js';
import './navigation.css';

/**
 * Grouped primary navigation built from the route table. Rendered twice by
 * the app layout: in the desktop sidebar and inside the mobile drawer.
 *
 * @param {{
 *   routes: import('../routes.js').AppRoute[],
 *   router: import('../../core/router/router.js').Router,
 *   label: string,
 *   showTooltips?: () => boolean,
 * }} options
 */
export function createNavigation(options) {
  /** @type {Array<{ link: HTMLAnchorElement, path: string }>} */
  const links = [];
  /** @type {Array<() => void>} */
  const cleanups = [];

  const sections = NAV_SECTIONS.map((section) => {
    const sectionRoutes = options.routes.filter((route) => route.nav?.section === section);
    if (sectionRoutes.length === 0) return null;

    const headingId = `nav-${options.label.replace(/\W+/g, '-').toLowerCase()}-${section.toLowerCase()}`;
    return h(
      'div',
      { class: 'nav__section' },
      h('h2', { class: 'nav__heading', id: headingId }, section),
      h(
        'ul',
        { class: 'nav__list', 'aria-labelledby': headingId },
        sectionRoutes.map((route) => {
          const link = /** @type {HTMLAnchorElement} */ (
            h(
              'a',
              { class: 'nav__link', href: route.path },
              route.nav ? icon(route.nav.icon, { size: 18 }) : null,
              h('span', { class: 'nav__label' }, route.title),
            )
          );
          links.push({ link, path: route.path });
          if (options.showTooltips) {
            cleanups.push(
              attachTooltip(link, route.title, { placement: 'right', when: options.showTooltips }),
            );
          }
          return h('li', null, link);
        }),
      ),
    );
  });

  const el = h('nav', { class: 'nav', 'aria-label': options.label }, sections);

  const update = () => {
    for (const { link, path } of links) {
      const active = options.router.isActive(path);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };

  return {
    el,
    update,
    destroy: () => cleanups.forEach((cleanup) => cleanup()),
  };
}
