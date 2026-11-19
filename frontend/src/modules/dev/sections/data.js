import { h } from '../../../core/dom/h.js';
import { formatMoney } from '../../../core/format/money.js';
import { createTable } from '../../../components/table/table.js';
import { createPagination } from '../../../components/pagination/pagination.js';
import { createTabs } from '../../../components/tabs/tabs.js';
import { createBadge } from '../../../components/badge/badge.js';
import { createSelect } from '../../../components/form/select.js';
import { createSkeleton, createLoadingRegion } from '../../../components/feedback/skeleton.js';
import { createEmptyState, createErrorState } from '../../../components/feedback/empty-state.js';
import { createButton } from '../../../components/button/button.js';

/**
 * SAMPLE DATA — exists only in this development-only gallery to exercise
 * the table component. Never import it from production code.
 */
const SAMPLE_ROWS = Array.from({ length: 23 }, (_, index) => {
  const names = [
    'Rooibos tea 80s',
    'White bread 700g',
    'Full cream milk 2L',
    'Maize meal 5kg',
    'Instant coffee 200g',
    'Apricot jam 450g',
  ];
  return {
    id: `sample-${index + 1}`,
    name: `${names[index % names.length]}`,
    sku: `SKU-${String(1000 + index * 7)}`,
    stock: (index * 13) % 41,
    priceMinor: 1499 + ((index * 1373) % 18_000),
  };
});

const PAGE_SIZE = 8;

export function dataSections() {
  return [
    {
      id: 'tables',
      title: 'Tables & pagination',
      description:
        'Sortable headers, right-aligned numbers, and built-in loading, empty and error states. Uses sample data (development only).',
      render: () => {
        let sort = /** @type {import('../../../components/table/table.js').SortState} */ ({
          key: 'name',
          direction: 'asc',
        });
        let page = 1;

        const sortedRows = () =>
          [...SAMPLE_ROWS].sort((a, b) => {
            const left = /** @type {any} */ (a)[sort.key];
            const right = /** @type {any} */ (b)[sort.key];
            const result =
              typeof left === 'number' ? left - right : String(left).localeCompare(String(right));
            return sort.direction === 'asc' ? result : -result;
          });

        const showPage = () =>
          table.setRows(sortedRows().slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE));

        const table = createTable({
          caption: 'Sample products',
          rowKey: (row) => row.id,
          sort,
          onSort: (next) => {
            sort = next;
            table.setSort(sort);
            showPage();
          },
          columns: [
            { key: 'name', header: 'Product', sortable: true },
            { key: 'sku', header: 'SKU', render: (row) => h('code', null, row.sku) },
            {
              key: 'stock',
              header: 'Stock',
              align: 'end',
              sortable: true,
              render: (row) =>
                row.stock === 0
                  ? createBadge({ label: 'Out of stock', tone: 'danger' })
                  : row.stock < 8
                    ? createBadge({ label: `${row.stock} low`, tone: 'warning' })
                    : String(row.stock),
            },
            {
              key: 'priceMinor',
              header: 'Price',
              align: 'end',
              sortable: true,
              render: (row) => formatMoney(row.priceMinor),
            },
          ],
          empty: {
            title: 'No products found',
            description: 'Try a different search or add your first product.',
            icon: 'package',
            actions: createButton({
              label: 'Add product',
              icon: 'plus',
              size: 'sm',
              variant: 'primary',
            }),
          },
        });

        const pagination = createPagination({
          page,
          pageSize: PAGE_SIZE,
          total: SAMPLE_ROWS.length,
          onChange: (next) => {
            page = next;
            pagination.update({ page });
            showPage();
          },
        });

        const stateSelect = createSelect({
          label: 'Table state',
          value: 'ready',
          options: [
            { value: 'ready', label: 'Loaded' },
            { value: 'loading', label: 'Loading' },
            { value: 'empty', label: 'Empty' },
            { value: 'error', label: 'Error' },
          ],
          onChange: (value) => {
            if (value === 'loading') table.setLoading(true);
            else if (value === 'empty') table.setRows([]);
            else if (value === 'error')
              table.setError({
                description: 'The server did not respond.',
                onRetry: () => showPage(),
              });
            else showPage();
            pagination.el.hidden = value !== 'ready';
          },
        });

        showPage();
        return [
          h('div', { style: { maxWidth: '14rem' } }, stateSelect.el),
          table.el,
          pagination.el,
        ];
      },
    },
    {
      id: 'tabs',
      title: 'Tabs',
      description:
        'Arrow keys move between tabs (roving focus). Panels render on first view and keep their state.',
      render: () =>
        createTabs({
          label: 'Product sections',
          tabs: [
            {
              id: 'details',
              label: 'Details',
              icon: 'package',
              render: () => h('p', { class: 'text-muted' }, 'Name, description and category.'),
            },
            {
              id: 'pricing',
              label: 'Pricing',
              icon: 'wallet',
              render: () =>
                h('p', { class: 'text-muted' }, 'Cost price, selling price and VAT category.'),
            },
            {
              id: 'stock',
              label: 'Stock',
              icon: 'boxes',
              render: () =>
                h('p', { class: 'text-muted' }, 'Stock per branch and movement history.'),
            },
          ],
        }).el,
    },
    {
      id: 'loading-empty-error',
      title: 'Loading, empty & error states',
      description:
        'Every screen region needs all three. Skeletons are decorative; the region announces "Loading…" to screen readers.',
      render: () =>
        h(
          'div',
          { class: 'gallery-grid' },
          h(
            'div',
            { class: 'surface', style: { padding: 'var(--space-5)' } },
            h(
              'div',
              { class: 'gallery-stack' },
              h(
                'div',
                { class: 'gallery-skeleton-card' },
                createSkeleton({ variant: 'circle' }),
                h('div', null, createSkeleton({ width: '50%' }), createSkeleton({ width: '80%' })),
              ),
              createLoadingRegion({ lines: 3 }),
            ),
          ),
          h(
            'div',
            { class: 'surface' },
            createEmptyState({
              icon: 'inbox',
              title: 'No parked sales',
              description: 'Sales you park appear here.',
              compact: true,
            }),
          ),
          h('div', { class: 'surface' }, createErrorState({ compact: true, onRetry: () => {} })),
          h(
            'div',
            { class: 'surface' },
            createEmptyState({
              icon: 'wifi-off',
              title: 'You are offline',
              description: 'Reconnect to load the latest prices.',
              compact: true,
            }),
          ),
        ),
    },
  ];
}
