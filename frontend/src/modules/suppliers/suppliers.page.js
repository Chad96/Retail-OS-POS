import { h } from '../../core/dom/h.js';
import { listSuppliers, updateSupplier } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import '../products/products.css'; // shared toolbar styles
import { openSupplierDialog } from './supplier-dialog.js';
import './suppliers.css';

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;
const STATUSES = /** @type {const} */ (['active', 'archived', 'all']);

/**
 * The businesses you buy from: add and edit them, archive the ones you no longer
 * use, and jump to everything ordered from each. Archived suppliers keep their
 * history but cannot be ordered from.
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
      status: /** @type {'active' | 'archived' | 'all'} */ (
        STATUSES.includes(/** @type {any} */ (initialStatus)) ? initialStatus : 'active'
      ),
      page: Math.max(1, Number(ctx.query.get('page')) || 1),
    };
    let destroyed = false;
    let requestId = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let searchTimer;

    const search = createInput({
      label: 'Search suppliers',
      hideLabel: true,
      type: 'search',
      icon: 'search',
      placeholder: 'Search by name or contact',
      value: state.query,
      autocomplete: 'off',
    });
    search.input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = search.getValue().trim();
        state.page = 1;
        void load();
      }, SEARCH_DELAY_MS);
    });
    const statusFilter = createSelect({
      label: 'Show',
      hideLabel: true,
      options: [
        { value: 'active', label: 'Active suppliers' },
        { value: 'archived', label: 'Archived suppliers' },
        { value: 'all', label: 'All suppliers' },
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        state.page = 1;
        void load();
      },
    });

    const table = createTable({
      caption: 'Suppliers',
      loading: true,
      rowKey: (supplier) => supplier.id,
      onRowClick: (supplier) =>
        void openSupplierDialog({ supplier, canManage, onSaved: () => void load() }),
      columns: [
        {
          key: 'name',
          header: 'Supplier',
          render: (supplier) =>
            h(
              'div',
              { class: 'person' },
              h('span', { class: 'person__name' }, supplier.name),
              supplier.contactName
                ? h('span', { class: 'person__email' }, supplier.contactName)
                : null,
            ),
        },
        {
          key: 'phone',
          header: 'Phone',
          render: (supplier) => supplier.phone ?? '-',
        },
        {
          key: 'terms',
          header: 'Payment terms',
          render: (supplier) => supplier.paymentTerms ?? '-',
        },
        {
          key: 'status',
          header: 'Status',
          render: (supplier) =>
            supplier.isActive
              ? createBadge({ label: 'Active', tone: 'success', dot: true })
              : createBadge({ label: 'Archived', tone: 'neutral', dot: true }),
        },
        {
          key: 'actions',
          header: 'Actions',
          hideHeader: true,
          align: 'end',
          render: (supplier) =>
            h(
              'div',
              { class: 'row-actions' },
              createButton({
                label: `Orders from ${supplier.name}`,
                size: 'sm',
                onClick: (/** @type {Event} */ event) => {
                  event.stopPropagation();
                  void ctx.router.navigate(`/purchases?supplier=${supplier.id}`);
                },
              }),
              canManage
                ? createButton({
                    label: supplier.isActive
                      ? `Archive ${supplier.name}`
                      : `Restore ${supplier.name}`,
                    size: 'sm',
                    variant: 'ghost',
                    onClick: (/** @type {Event} */ event) => {
                      event.stopPropagation();
                      void toggleArchived(supplier);
                    },
                  })
                : null,
            ),
        },
      ],
    });
    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Supplier pages',
      onChange: (page) => {
        state.page = page;
        void load();
      },
    });
    pagination.el.hidden = true;

    /** @param {import('../../core/api/resources.js').Supplier} supplier */
    async function toggleArchived(supplier) {
      if (supplier.isActive) {
        const ok = await confirmDialog({
          title: `Archive ${supplier.name}?`,
          message:
            'You can no longer order from them, but their purchase history is kept and you can restore them at any time.',
          confirmLabel: 'Archive',
          tone: 'danger',
        });
        if (!ok) return;
      }
      try {
        await updateSupplier(supplier.id, { isActive: !supplier.isActive });
        void load();
      } catch (error) {
        toast.error('Could not change the supplier', {
          message: describeApiError(error, 'Please try again.'),
        });
      }
    }

    const syncUrl = () => {
      const url = new URL(window.location.href);
      const set = (/** @type {string} */ key, /** @type {string} */ value) =>
        value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
      set('q', state.query);
      set('status', state.status === 'active' ? '' : state.status);
      set('page', state.page > 1 ? String(state.page) : '');
      window.history.replaceState(null, '', url);
    };

    async function load() {
      const id = ++requestId;
      syncUrl();
      table.setLoading(true);
      table.setEmpty(
        state.query || state.status !== 'active'
          ? {
              title: 'No suppliers match',
              description: 'Try a different search.',
              icon: 'search-x',
            }
          : {
              title: 'No suppliers yet',
              description: canManage
                ? 'Add the businesses you buy from, then raise purchase orders to them.'
                : 'A manager can add the businesses you buy from.',
              icon: 'truck',
            },
      );
      try {
        const result = await listSuppliers({
          query: state.query,
          status: state.status,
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
          description: describeApiError(error, 'We could not load your suppliers.'),
          onRetry: () => void load(),
        });
      }
    }

    const page = h(
      'div',
      { class: 'page' },
      createPageHeader({
        title: 'Suppliers',
        description: 'The businesses you buy from.',
        actions: canManage
          ? createButton({
              label: 'Add supplier',
              icon: 'plus',
              variant: 'primary',
              onClick: () => void openSupplierDialog({ onSaved: () => void load() }),
            })
          : null,
      }),
      h('div', { class: 'toolbar toolbar--two' }, search.el, statusFilter.el),
      h('div', { class: 'suppliers-content' }, table.el, pagination.el),
    );
    void load();

    outlet.append(page);
    return () => {
      destroyed = true;
      clearTimeout(searchTimer);
    };
  },
};
