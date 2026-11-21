import { h } from '../../core/dom/h.js';
import './auth.css';

/**
 * Card used by every pre-workspace screen. Its <h1> receives focus after
 * navigation (data-page-heading), like page headers elsewhere.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   children?: import('../../core/dom/h.js').Child,
 *   footer?: import('../../core/dom/h.js').Child,
 *   wide?: boolean,
 * }} options
 */
export function createAuthCard(options) {
  return h(
    'section',
    { class: ['auth-card', { 'auth-card--wide': options.wide }] },
    h(
      'header',
      { class: 'auth-card__header' },
      h(
        'h1',
        { class: 'auth-card__title', tabindex: '-1', 'data-page-heading': '' },
        options.title,
      ),
      options.description ? h('p', { class: 'auth-card__description' }, options.description) : null,
    ),
    options.children ? h('div', { class: 'auth-card__body' }, options.children) : null,
    options.footer ? h('footer', { class: 'auth-card__footer' }, options.footer) : null,
  );
}
