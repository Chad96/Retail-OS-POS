import { h } from '../../core/dom/h.js';
import { listTransfers } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createSelect } from '../../components/form/select.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import '../products/products.css'; // shared toolbar and badge-row styles
import { createInventoryNav } from './inventory-nav.js';
import { openTransferDialog } from './transfer-dialog.js';
import './inventory.css';

const PAGE_SIZE = 25;
const STATUSES = /** @type {const} */ (['all', 'in_transit', 'received', 'cancelled']);

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/** @param {import('../../core/api/resources.js').TransferSummary['status']} status */
export function transferStatusBadge(status) {
  if (status === 'in_transit')
    return createBadge({ label: 'In transit', tone: 'warning', dot: true });
  if (status === 'received') return createBadge({ label: 'Received', tone: 'success', dot: true });
  return createBadge({ label: 'Cancelled', tone: 'neutral', dot: true });
}

/**
 * Stock moving between branches, for the branch chosen in the branch switcher
 * (both what it has sent and what is on its way to it).
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canAdjust = workspace.can('inventory.adjust');

    const initialStatus = ctx.query.get('status');
    const state = {
      status: /** @type {typeof STATUSES[number]} */ (
        STATUSES.includes(/** @type {any} */ (initialStatus)) ? initialStatus : 'all'
      ),
      page: Math.max(1, Number(ctx.query.get('page')) || 1),
    };
    let destroyed = false;
    let requestId = 0;
    let branchId = workspace.getState().activeBranchId;

    const currentBranch = () => {
      const { branches, activeBranchId } = workspace.getState();
      return branches.find((b) => b.id === activeBranchId) ?? null;
    };

    const statusFilter = createSelect({
      label: 'Show',
      hideLabel: true,
      options: [
        { value: 'all', label: 'All transfers' },
        { value: 'in_transit', label: 'In transit' },
        { value: 'received', label: 'Received' },
        { value: 'cancelled', label: 'Cancelled' },
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        state.page = 1;
        void load();
      },
    });

    const table = createTable({
      caption: 'Transfers',
      loading: true,
      rowKey: (transfer) => transfer.id,
      onRowClick: (transfer) => void ctx.router.navigate(`/inventory/transfers/${transfer.id}`),
      columns: [
        {
          key: 'route',
          header: 'Transfer',
          render: (transfer) =>
            h(
              'div',
              { class: 'person' },
              h(
                'a',
                { class: 'person__name', href: `/inventory/transfers/${transfer.id}` },
                `${transfer.from.name} to ${transfer.to.name}`,
              ),
              transfer.note ? h('span', { class: 'person__email' }, transfer.note) : null,
            ),
        },
        {
          key: 'direction',
          header: 'For this branch',
          render: (transfer) => {
            const here = branchId;
            if (transfer.from.id === here) return 'Sent';
            if (transfer.to.id === here) return 'Incoming';
            return '-';
          },
        },
        {
          key: 'items',
          header: 'Items',
          align: 'end',
          render: (transfer) => String(transfer.itemCount),
        },
        {
          key: 'status',
          header: 'Status',
          render: (transfer) => transferStatusBadge(transfer.status),
        },
        {
          key: 'when',
          header: 'Sent',
          render: (transfer) => when.format(new Date(transfer.createdAt)),
        },
      ],
    });

    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Transfers pages',
      onChange: (page) => {
        state.page = page;
        void load();
        document.getElementById('main')?.focus({ preventScroll: false });
      },
    });
    pagination.el.hidden = true;

    const newTransfer = () => {
      const { branches } = workspace.getState();
      const from = currentBranch();
      if (!from) return;
      void openTransferDialog({
        from,
        destinations: branches.filter((b) => b.id !== from.id),
        onCreated: (id) => void ctx.router.navigate(`/inventory/transfers/${id}`),
      });
    };

    const heading = h('p', { class: 'text-muted stock-branch' });
    const toolbar = h('div', { class: 'toolbar toolbar--one' }, statusFilter.el);
    const noBranch = createEmptyState({
      icon: 'store',
      title: 'No branch to show',
      description: 'You have not been given access to a branch yet.',
    });
    const page = h('div', { class: 'page' });

    const syncUrl = () => {
      const url = new URL(window.location.href);
      if (state.status !== 'all') url.searchParams.set('status', state.status);
      else url.searchParams.delete('status');
      if (state.page > 1) url.searchParams.set('page', String(state.page));
      else url.searchParams.delete('page');
      window.history.replaceState(null, '', url);
    };

    async function load() {
      if (!branchId) return;
      const id = ++requestId;
      const forBranch = branchId;
      syncUrl();
      table.setLoading(true);
      table.setEmpty(
        state.status !== 'all'
          ? { title: 'No transfers match', description: 'Try another status.', icon: 'search-x' }
          : {
              title: 'No transfers yet',
              description: 'Send stock to another branch and it will be tracked here.',
              icon: 'truck',
            },
      );
      try {
        const result = await listTransfers(forBranch, {
          status: state.status,
          page: state.page,
          pageSize: PAGE_SIZE,
        });
        if (destroyed || id !== requestId) return;
        if (result.items.length === 0 && result.total > 0 && state.page > 1) {
          state.page = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
          void load();
          return;
        }
        table.setRows(result.items);
        pagination.update({ page: result.page, total: result.total, pageSize: PAGE_SIZE });
        pagination.el.hidden = result.total === 0;
      } catch (error) {
        if (destroyed || id !== requestId) return;
        pagination.el.hidden = true;
        table.setError({
          description: describeApiError(error, 'We could not load your transfers.'),
          onRetry: () => void load(),
        });
      }
    }

    const renderPage = () => {
      const branch = currentBranch();
      const others = workspace.getState().branches.filter((b) => b.id !== branch?.id);
      heading.textContent = branch ? `Transfers sent from or arriving at ${branch.name}.` : '';
      page.replaceChildren(
        createPageHeader({
          title: 'Inventory',
          description: 'How much you have of each item, branch by branch.',
          actions:
            canAdjust && branch
              ? createButton({
                  label: 'New transfer',
                  icon: 'plus',
                  variant: 'primary',
                  disabled: others.length === 0,
                  onClick: newTransfer,
                })
              : null,
        }),
        createInventoryNav('transfers'),
        ...(branch
          ? [
              heading,
              ...(others.length === 0
                ? [
                    h(
                      'p',
                      { class: 'text-muted' },
                      'Add a second branch under Branches to start transferring stock.',
                    ),
                  ]
                : []),
              toolbar,
              h('div', { class: 'stock-content' }, table.el, pagination.el),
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
      unsubscribe();
    };
  },
};
