import { h } from '../../core/dom/h.js';
import { getStockSummary, listStock } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { unitLabel } from '../products/catalogue-options.js';
import { openAdjustStockDialog, openReorderLevelDialog } from './adjust-dialog.js';
import { openStockHistoryDialog } from './history-dialog.js';
import { createInventoryNav } from './inventory-nav.js';
import { itemName } from './stock-options.js';
import '../products/products.css'; // shared toolbar and badge-row styles
import './inventory.css';

const PAGE_SIZE = 25;
const STATUSES = /** @type {const} */ (['all', 'low', 'out']);
const SEARCH_DELAY_MS = 300;

/**
 * Stock levels for the branch chosen in the branch switcher. Each branch has
 * its own counts; every change is recorded as a movement in the item's history.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canAdjust = workspace.can('inventory.adjust');
    const canViewCosts = workspace.can('products.view_costs');

    const initialStatus = ctx.query.get('status');
    const state = {
      query: ctx.query.get('q') ?? '',
      status: /** @type {'all' | 'low' | 'out'} */ (
        STATUSES.includes(/** @type {any} */ (initialStatus)) ? initialStatus : 'all'
      ),
      page: Math.max(1, Number(ctx.query.get('page')) || 1),
    };

    let destroyed = false;
    let requestId = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let searchTimer;
    let branchId = workspace.getState().activeBranchId;

    const currentBranch = () => {
      const { branches, activeBranchId } = workspace.getState();
      return branches.find((b) => b.id === activeBranchId) ?? null;
    };

    // ---- Controls ---------------------------------------------------------
    const search = createInput({
      label: 'Search stock',
      hideLabel: true,
      type: 'search',
      icon: 'search',
      placeholder: 'Search by name, SKU or barcode',
      value: state.query,
      autocomplete: 'off',
    });
    const statusFilter = createSelect({
      label: 'Show',
      hideLabel: true,
      options: [
        { value: 'all', label: 'All items' },
        { value: 'low', label: 'Low stock' },
        { value: 'out', label: 'Out of stock' },
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        state.page = 1;
        void load();
      },
    });
    search.input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = search.getValue().trim();
        state.page = 1;
        void load();
      }, SEARCH_DELAY_MS);
    });
    search.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        clearTimeout(searchTimer);
        state.query = search.getValue().trim();
        state.page = 1;
        void load();
      }
    });

    // ---- Summary ----------------------------------------------------------
    const summary = h('dl', { class: 'stock-summary', 'aria-label': 'Stock summary' });
    /** @param {string} term @param {string} value @param {string} [tone] */
    const summaryItem = (term, value, tone) =>
      h(
        'div',
        { class: ['stock-summary__item', tone ? `stock-summary__item--${tone}` : null] },
        h('dt', null, term),
        h('dd', null, value),
      );
    const renderSummary = (/** @type {import('../../core/api/resources.js').StockSummary} */ s) => {
      summary.replaceChildren(
        summaryItem('Items tracked', formatQuantity(s.itemCount)),
        summaryItem('Low stock', formatQuantity(s.lowCount), s.lowCount > 0 ? 'warn' : undefined),
        summaryItem('Out of stock', formatQuantity(s.outCount), s.outCount > 0 ? 'bad' : undefined),
        ...(canViewCosts && s.valueCents !== null
          ? [
              summaryItem(
                s.uncostedCount > 0
                  ? 'Stock value (excl. items with no cost)'
                  : 'Stock value (at cost)',
                formatMoney(s.valueCents),
              ),
            ]
          : []),
      );
    };

    // ---- Table ------------------------------------------------------------
    /** @type {import('../../components/table/table.js').Column<import('../../core/api/resources.js').StockItem>[]} */
    const columns = [
      {
        key: 'name',
        header: 'Item',
        render: (item) =>
          h(
            'div',
            { class: 'person' },
            h('span', { class: 'person__name' }, itemName(item)),
            h('span', { class: 'person__email' }, item.sku),
          ),
      },
      {
        key: 'quantity',
        header: 'In stock',
        align: 'end',
        render: (item) =>
          h(
            'span',
            { class: ['qty', item.quantity <= 0 ? 'qty--out' : null] },
            `${formatQuantity(item.quantity)} ${unitLabel(item.unit).toLowerCase()}`,
          ),
      },
      {
        key: 'reorder',
        header: 'Reorder level',
        align: 'end',
        render: (item) => (item.reorderLevel === null ? '-' : formatQuantity(item.reorderLevel)),
      },
      {
        key: 'status',
        header: 'Status',
        render: (item) => {
          if (item.quantity <= 0)
            return createBadge({ label: 'Out of stock', tone: 'danger', dot: true });
          if (item.isLow) return createBadge({ label: 'Low', tone: 'warning', dot: true });
          return createBadge({ label: 'OK', tone: 'success', dot: true });
        },
      },
    ];
    if (canViewCosts) {
      columns.push({
        key: 'value',
        header: 'Value',
        align: 'end',
        render: (item) => (item.valueCents === null ? '-' : formatMoney(item.valueCents)),
      });
    }
    columns.push({
      key: 'actions',
      header: 'Actions',
      hideHeader: true,
      align: 'end',
      render: (item) => {
        const branch = currentBranch();
        if (!branch) return null;
        return h(
          'div',
          { class: 'badge-row' },
          canAdjust
            ? createButton({
                label: `Change stock of ${itemName(item)}`,
                icon: 'plus',
                size: 'sm',
                onClick: () =>
                  void openAdjustStockDialog({ branch, item, onChanged: () => void load() }),
              })
            : null,
          canAdjust
            ? createButton({
                label: `Reorder level of ${itemName(item)}`,
                icon: 'settings',
                iconOnly: true,
                variant: 'ghost',
                size: 'sm',
                onClick: () =>
                  void openReorderLevelDialog({ branch, item, onChanged: () => void load() }),
              })
            : null,
          createButton({
            label: `History of ${itemName(item)}`,
            icon: 'clipboard-list',
            iconOnly: true,
            variant: 'ghost',
            size: 'sm',
            onClick: () =>
              void openStockHistoryDialog({
                branch,
                item,
                canAdjust,
                onChanged: () => void load(),
              }),
          }),
        );
      },
    });

    const table = createTable({
      caption: 'Stock levels',
      loading: true,
      rowKey: (item) => item.variantId,
      columns,
    });

    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Stock pages',
      onChange: (page) => {
        state.page = page;
        void load();
        document.getElementById('main')?.focus({ preventScroll: false });
      },
    });
    pagination.el.hidden = true;

    const content = h('div', { class: 'stock-content' }, summary, table.el, pagination.el);
    const noBranch = createEmptyState({
      icon: 'store',
      title: 'No branch to show',
      description:
        'You have not been given access to a branch yet. Ask an owner to add you to one.',
    });
    const heading = h('p', { class: 'text-muted stock-branch' });
    const toolbar = h(
      'div',
      { class: 'toolbar toolbar--two', role: 'search' },
      h('div', { class: 'toolbar__search' }, search.el),
      statusFilter.el,
    );
    const page = h('div', { class: 'page' });

    // ---- Behaviour --------------------------------------------------------
    const filtersActive = () => state.query !== '' || state.status !== 'all';

    const syncUrl = () => {
      const url = new URL(window.location.href);
      const set = (/** @type {string} */ key, /** @type {string} */ value, fallback = '') => {
        if (value && value !== fallback) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
      };
      set('q', state.query);
      set('status', state.status, 'all');
      set('page', String(state.page), '1');
      window.history.replaceState(null, '', url);
    };

    async function load() {
      if (!branchId) return;
      const id = ++requestId;
      const forBranch = branchId;
      syncUrl();
      table.setLoading(true);
      table.setEmpty(
        filtersActive()
          ? {
              title: 'No items match',
              description: 'Try a different search or filter.',
              icon: 'search-x',
            }
          : {
              title: 'No tracked items yet',
              description: 'Products with stock tracking turned on appear here.',
              icon: 'boxes',
            },
      );
      try {
        const [result, totals] = await Promise.all([
          listStock(forBranch, {
            query: state.query,
            status: state.status,
            page: state.page,
            pageSize: PAGE_SIZE,
          }),
          getStockSummary(forBranch),
        ]);
        // The branch changed or a newer request started while this one ran.
        if (destroyed || id !== requestId) return;

        if (result.items.length === 0 && result.total > 0 && state.page > 1) {
          state.page = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
          void load();
          return;
        }
        renderSummary(totals);
        table.setRows(result.items);
        pagination.update({ page: result.page, total: result.total, pageSize: PAGE_SIZE });
        pagination.el.hidden = result.total === 0;
      } catch (error) {
        if (destroyed || id !== requestId) return;
        pagination.el.hidden = true;
        table.setError({
          description: describeApiError(error, 'We could not load your stock.'),
          onRetry: () => void load(),
        });
      }
    }

    const renderPage = () => {
      const branch = currentBranch();
      heading.textContent = branch ? `Showing stock for ${branch.name}.` : '';
      page.replaceChildren(
        createPageHeader({
          title: 'Inventory',
          description: 'How much you have of each item, branch by branch.',
        }),
        createInventoryNav('stock'),
        ...(branch ? [heading, toolbar, content] : [noBranch]),
      );
    };

    renderPage();
    void load();

    // Reload when someone picks another branch in the switcher.
    const unsubscribe = workspace.subscribe(() => {
      const next = workspace.getState().activeBranchId;
      if (next === branchId) return;
      branchId = next;
      state.page = 1;
      renderPage();
      void load();
    });

    outlet.append(page);

    return () => {
      destroyed = true;
      clearTimeout(searchTimer);
      unsubscribe();
    };
  },
};
