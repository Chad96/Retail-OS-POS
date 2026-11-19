import { h } from '../../core/dom/h.js';
import { icon } from '../../components/icon/icon.js';
import './brand.css';

/**
 * RetailOS wordmark. Links home unless `asLink` is false.
 *
 * @param {{ asLink?: boolean, compact?: boolean }} [options]
 */
export function createBrand(options = {}) {
  const content = [
    h(
      'span',
      { class: 'brand__mark', 'aria-hidden': 'true' },
      icon('store', { size: 18, strokeWidth: 2 }),
    ),
    h(
      'span',
      { class: 'brand__text' },
      h('span', { class: 'brand__name' }, 'RetailOS'),
      options.compact ? null : h('span', { class: 'brand__product' }, 'POS'),
    ),
  ];
  return options.asLink === false
    ? h('span', { class: 'brand' }, content)
    : h('a', { class: 'brand', href: '/', 'aria-label': 'RetailOS POS home' }, content);
}
