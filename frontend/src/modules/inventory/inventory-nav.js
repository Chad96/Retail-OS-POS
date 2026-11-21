import { h } from '../../core/dom/h.js';
import './inventory.css';

const LINKS = [
  { id: 'stock', label: 'Stock levels', href: '/inventory' },
  { id: 'transfers', label: 'Transfers', href: '/inventory/transfers' },
  { id: 'stocktakes', label: 'Stocktakes', href: '/inventory/stocktakes' },
];

/**
 * Links between the inventory screens. Plain links (not tabs) because each
 * screen has its own address that can be bookmarked and shared.
 *
 * @param {'stock' | 'transfers' | 'stocktakes'} active
 */
export function createInventoryNav(active) {
  return h(
    'nav',
    { class: 'subnav', 'aria-label': 'Inventory sections' },
    LINKS.map((link) =>
      h(
        'a',
        {
          class: ['subnav__link', { 'is-active': link.id === active }],
          href: link.href,
          'aria-current': link.id === active ? 'page' : undefined,
        },
        link.label,
      ),
    ),
  );
}
