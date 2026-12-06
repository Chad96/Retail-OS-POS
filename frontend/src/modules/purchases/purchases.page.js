import { h } from '../../core/dom/h.js';
import { listPurchaseOrders, listSuppliers } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { PO_STATUS_LABEL, poStatusBadge, poTitle } from './po-status.js';
import { openThresholdDialog } from './threshold-dialog.js';
import './purchases.css';

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;
const STATUSES = /** @type {const} */ ([
  'draft',
  'submitted',
  'approved',
  'partially_received',
  'received',
  'closed',
  'cancelled',
]);
const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' });

/**
 * Purchase orders for the branch chosen in the branch switcher: find one by number,
 * status or supplier, open it, or raise a new one. The filters live in the address
 * bar, so a view can be bookmarked (the Suppliers page links here for one supplier).
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canManage = workspace.can('purchases.manage');

    const initialStatus = ctx.query.get('status');
    const state = {
      query: ctx.query.get('q') ?? '',
      status: /** @type {'' | typeof STATUSES[number]} */ (
        STATUSES.includes(/** @type {any} */ (initialStatus)) ? initialStatus : ''
      ),
      supplierId: ctx.query.get('supplier') ?? '',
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
    const refilter = () => {
      state.page = 1;
      void load();
    };

    const search = createInput({
      label: 'Find an order',
      hideLabel: true,
      type: 'search',
      icon: 'search',
      placeholder: 'PO number, for example PO-000012',
      value: state.query,
      autocomplete: 'off',
    });
    search.input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = search.getValue().trim();
        refilter();
      }, SEARCH_DELAY_MS);
    });
    const statusFilter = createSelect({
      label: 'Status',
      hideLabel: true,
      options: [
        { value: '', label: 'Every status' },
        ...STATUSES.map((status) => ({ value: status, label: PO_STATUS_LABEL[status] })),
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        refilter();
      },
    });
    const supplierFilter = createSelect({
      label: 'Supplier',
      hideLabel: true,
      options: [{ value: '', label: 'Every supplier' }],
      value: state.supplierId,
      onChange: (value) => {
        state.supplierId = value;
        refilter();
      },
    });
    // Fill in the supplier choices (archived ones too: their orders still matter).
    void listSuppliers({ status: 'all', pageSize: 100 })
      .then((result) => {
        if (destroyed) return;
        supplierFilter.select.replaceChildren(
          h('option', { value: '' }, 'Every supplier'),
          ...result.items.map((s) => h('option', { value: s.id }, s.name)),
        );
        supplierFilter.select.value = state.supplierId;
      })
      .catch(() => {
        // The filter simply stays on "Every supplier".
      });

    const table = createTable({
      caption: 'Purchase orders',
      loading: true,
      rowKey: (order) => order.id,
      onRowClick: (order) => void ctx.router.navigate(`/purchases/${order.id}`),
      columns: [
        {
          key: 'number',
          header: 'Order',
          render: (order) =>
            h('a', { class: 'person__name', href: `/purchases/${order.id}` }, poTitle(order)),
        },
        { key: 'supplier', header: 'Supplier', render: (order) => order.supplier.name },
        { key: 'status', header: 'Status', render: (order) => poStatusBadge(order.status) },
        {
          key: 'expected',
          header: 'Expected',
          render: (order) =>
            order.expectedDate ? when.format(new Date(`${order.expectedDate}T00:00:00`)) : '-',
        },
        {
          key: 'lines',
          header: 'Items',
          align: 'end',
          render: (order) => String(order.lineCount),
        },
        {
          key: 'total',
          header: 'Total (excl. VAT)',
          align: 'end',
          render: (order) => formatMoney(order.totalCents),
        },
      ],
    });
    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Purchase order pages',
      onChange: (page) => {
        state.page = page;
        void load();
        document.getElementById('main')?.focus({ preventScroll: false });
      },
    });
    pagination.el.hidden = true;

    const syncUrl = () => {
      const url = new URL(window.location.href);
      const set = (/** @type {string} */ key, /** @type {string} */ value) =>
        value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
      set('q', state.query);
      set('status', state.status);
      set('supplier', state.supplierId);
      set('page', state.page > 1 ? String(state.page) : '');
      window.history.replaceState(null, '', url);
    };

    async function load() {
      if (!branchId) return;
      const id = ++requestId;
      const forBranch = branchId;
      syncUrl();
      table.setLoading(true);
      table.setEmpty(
        state.query || state.status || state.supplierId
          ? { title: 'No orders match', description: 'Try different filters.', icon: 'search-x' }
          : {
              title: 'No purchase orders yet',
              description: canManage
                ? 'Raise an order to a supplier and it is tracked here.'
                : 'Orders raised at this branch appear here.',
              icon: 'clipboard-list',
            },
      );
      try {
        const result = await listPurchaseOrders(forBranch, {
          query: state.query,
          ...(state.status ? { status: state.status } : {}),
          supplierId: state.supplierId,
          page: state.page,
          pageSize: PAGE_SIZE,
        });
        if (destroyed || id !== requestId) return;
        table.setRows(result.items);
        pagination.update({ page: result.page, total: result.total, pageSize: PAGE_SIZE });
        pagination.el.hidden = result.total === 0;
      } catch (error) {
        if (destroyed || id !== requestId) return;
        pagination.el.hidden = true;
        table.setError({
          description: describeApiError(error, 'We could not load your purchase orders.'),
          onRetry: () => void load(),
        });
      }
    }

    const noBranch = createEmptyState({
      icon: 'store',
      title: 'No branch to show',
      description: 'You have not been given access to a branch yet.',
    });
    const heading = h('p', { class: 'text-muted purchases-branch' });
    const page = h('div', { class: 'page' });

    const renderPage = () => {
      const branch = currentBranch();
      heading.textContent = branch ? `Orders for delivery to ${branch.name}.` : '';
      page.replaceChildren(
        createPageHeader({
          title: 'Purchase orders',
          description: 'What you are buying, from whom, and what is waiting for approval.',
          actions: canManage
            ? h(
                'div',
                { class: 'row-actions' },
                createButton({
                  label: 'Approval limit',
                  onClick: () => void openThresholdDialog(),
                }),
                createButton({
                  label: 'New purchase order',
                  icon: 'plus',
                  variant: 'primary',
                  disabled: !branch,
                  onClick: () => void ctx.router.navigate('/purchases/new'),
                }),
              )
            : null,
        }),
        ...(branch
          ? [
              heading,
              h(
                'div',
                { class: 'purchases-toolbar' },
                search.el,
                statusFilter.el,
                supplierFilter.el,
              ),
              h('div', { class: 'purchases-content' }, table.el, pagination.el),
            ]
          : [noBranch]),
      );
    };

    renderPage();
    void load();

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
