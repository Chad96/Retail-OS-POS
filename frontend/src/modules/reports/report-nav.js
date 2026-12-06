import { h } from '../../core/dom/h.js';
import { createButton } from '../../components/button/button.js';

const LINKS = [
  { id: 'sales', label: 'Sales and profit', href: '/reports' },
  { id: 'stock', label: 'Stock value', href: '/reports/stock' },
  { id: 'vat', label: 'VAT', href: '/reports/vat' },
  { id: 'registers', label: 'Registers', href: '/reports/registers' },
];

/**
 * The row of links across the report screens.
 *
 * @param {'sales' | 'stock' | 'vat' | 'registers'} active
 */
export function createReportNav(active) {
  return h(
    'nav',
    { class: 'report-nav', 'aria-label': 'Reports' },
    LINKS.map((link) => {
      const button = createButton({
        label: link.label,
        href: link.href,
        size: 'sm',
        variant: link.id === active ? 'primary' : 'secondary',
      });
      if (link.id === active) button.setAttribute('aria-current', 'page');
      return button;
    }),
  );
}
