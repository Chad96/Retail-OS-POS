import { h } from '../../core/dom/h.js';
import { formatMoney } from '../../core/format/money.js';
import { createInput } from '../../components/form/input.js';
import { createButton } from '../../components/button/button.js';
import { createBadge } from '../../components/badge/badge.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import './pos.css';

/**
 * Point-of-sale screen — Phase 1 delivers the cashier-optimised *layout*
 * only: scanner/search bar, product grid region, always-visible cart,
 * totals breakdown and a large payment action.
 *
 * Nothing here pretends to work: controls that need the catalogue (Phase 3)
 * or checkout engine (Phase 4) are disabled and say so. Totals show the
 * genuine empty-cart values; real totals will come from the server, which is
 * authoritative for prices, discounts and VAT.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet) {
    const search = createInput({
      label: 'Scan or search products',
      hideLabel: true,
      type: 'search',
      icon: 'scan-barcode',
      size: 'lg',
      placeholder: 'Scan a barcode or search products',
      hint: 'Product search arrives with the catalogue in Phase 3; barcode scanning in Phase 4.',
      disabled: true,
      autocomplete: 'off',
    });

    const zero = formatMoney(0);

    outlet.append(
      h(
        'div',
        { class: 'pos' },
        h('h1', { class: 'sr-only', tabindex: '-1', 'data-page-heading': '' }, 'Point of Sale'),
        h(
          'section',
          { class: 'pos__catalogue', 'aria-label': 'Products' },
          h('div', { class: 'pos__search' }, search.el),
          h(
            'div',
            { class: 'pos__grid' },
            createEmptyState({
              icon: 'package',
              title: 'No products to sell yet',
              description:
                'Once products are added (Phase 3) they appear here as a fast, tappable grid filtered by category.',
              headingLevel: 'h2',
            }),
          ),
        ),
        h(
          'aside',
          { class: 'pos__cart', 'aria-labelledby': 'pos-cart-title' },
          h(
            'header',
            { class: 'pos__cart-header' },
            h('h2', { id: 'pos-cart-title' }, 'Current sale'),
            createBadge({ label: 'Walk-in', tone: 'neutral', icon: 'users' }),
          ),
          h(
            'div',
            { class: 'pos__cart-items' },
            createEmptyState({
              icon: 'shopping-cart',
              title: 'Cart is empty',
              description: 'Scan an item or tap a product to start a sale.',
              compact: true,
            }),
          ),
          h(
            'div',
            { class: 'pos__summary' },
            h(
              'dl',
              { class: 'pos__totals' },
              totalRow('Subtotal', zero),
              totalRow('Discounts', zero),
              totalRow('VAT', zero),
              totalRow('Total', zero, true),
            ),
            createButton({
              label: `Charge ${zero}`,
              variant: 'primary',
              size: 'xl',
              icon: 'wallet',
              block: true,
              disabled: true,
              className: 'pos__pay',
            }),
            h('p', { class: 'pos__note' }, 'Payments and receipts are enabled in Phase 4.'),
          ),
        ),
      ),
    );
  },
};

/**
 * @param {string} label
 * @param {string} value
 * @param {boolean} [grand]
 */
function totalRow(label, value, grand = false) {
  return h(
    'div',
    { class: ['pos__total-row', { 'pos__total-row--grand': grand }] },
    h('dt', null, label),
    h('dd', { class: 'tabular-nums' }, value),
  );
}
