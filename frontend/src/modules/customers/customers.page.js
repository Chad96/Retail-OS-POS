import { h } from '../../core/dom/h.js';
import { listCustomers } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import '../products/products.css'; // shared toolbar styles
import '../suppliers/suppliers.css'; // the two-column toolbar
import { openCustomerDialog } from './customer-dialog.js';

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;
const STATUSES = /** @type {const} */ (['active', 'archived', 'all']);

/**
 * Customers: optional profiles that can be attached to a sale at the till. A walk-in sale
 * needs no customer. Everyone who sells can search and add; an owner or manager opens a
 * profile to see more.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canCreate = workspace.can('customers.create');
    const canManage = workspace.can('customers.manage');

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
      label: 'Search customers',
      hideLabel: true,
      type: 'search',
      icon: 'search',
      placeholder: 'Search by name or phone number',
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
        { value: 'active', label: 'Active customers' },
        { value: 'archived', label: 'Archived customers' },
        { value: 'all', label: 'All customers' },
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        state.page = 1;
        void load();
      },
    });

    const table = createTable({
      caption: 'Customers',
      loading: true,
      rowKey: (customer) => customer.id,
      onRowClick: (customer) => void ctx.router.navigate(`/customers/${customer.id}`),
      columns: [
        {
          key: 'name',
          header: 'Customer',
          render: (customer) =>
            h(
              'a',
              {
                href: `/customers/${customer.id}`,
                class: 'person__name',
                onClick: (/** @type {Event} */ event) => event.stopPropagation(),
              },
              customer.name,
            ),
        },
        { key: 'phone', header: 'Phone', render: (customer) => customer.phone ?? '-' },
        {
          key: 'status',
          header: 'Status',
          render: (customer) =>
            customer.anonymised
              ? createBadge({ label: 'Anonymised', tone: 'neutral', dot: true })
              : customer.isActive
                ? createBadge({ label: 'Active', tone: 'success', dot: true })
                : createBadge({ label: 'Archived', tone: 'neutral', dot: true }),
        },
      ],
    });
    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Customer pages',
      onChange: (page) => {
        state.page = page;
        void load();
      },
    });
    pagination.el.hidden = true;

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
              title: 'No customers match',
              description: 'Try a different search.',
              icon: 'search-x',
            }
          : {
              title: 'No customers yet',
              description:
                'Customers are optional. Add one here, or at the till when a customer wants to be remembered.',
              icon: 'contact',
            },
      );
      try {
        const result = await listCustomers({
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
          description: describeApiError(error, 'We could not load your customers.'),
          onRetry: () => void load(),
        });
      }
    }

    const page = h(
      'div',
      { class: 'page' },
      createPageHeader({
        title: 'Customers',
        description: canManage
          ? 'People you have chosen to remember. A sale never needs one.'
          : 'Find or add a customer. A sale never needs one.',
        actions: h(
          'div',
          { class: 'row-actions' },
          workspace.can('loyalty.manage')
            ? createButton({ label: 'Loyalty programme', icon: 'gift', href: '/customers/loyalty' })
            : null,
          canCreate
            ? createButton({
                label: 'Add customer',
                icon: 'plus',
                variant: 'primary',
                onClick: () =>
                  void openCustomerDialog({
                    canManage,
                    onSaved: (customer) => void ctx.router.navigate(`/customers/${customer.id}`),
                  }),
              })
            : null,
        ),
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
