import { h } from '../../core/dom/h.js';
import './page-header.css';

/**
 * Standard page heading block. The <h1> is focusable (tabindex=-1) so the
 * app shell can move focus to it after client-side navigation, which is how
 * screen-reader users learn that the page changed.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   eyebrow?: import('../../core/dom/h.js').Child,
 *   actions?: import('../../core/dom/h.js').Child,
 * }} options
 */
export function createPageHeader(options) {
  return h(
    'header',
    { class: 'page-header' },
    h(
      'div',
      { class: 'page-header__text' },
      options.eyebrow ? h('div', { class: 'page-header__eyebrow' }, options.eyebrow) : null,
      h(
        'h1',
        { class: 'page-header__title', tabindex: '-1', 'data-page-heading': '' },
        options.title,
      ),
      options.description
        ? h('p', { class: 'page-header__description' }, options.description)
        : null,
    ),
    options.actions ? h('div', { class: 'page-header__actions' }, options.actions) : null,
  );
}
