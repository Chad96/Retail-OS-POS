import { h } from '../../core/dom/h.js';
import { listSales } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { openSaleReceiptDialog } from './sale-receipt-dialog.js';
import './sales.css';

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Completed sales for the branch chosen in the branch switcher: find one by
 * invoice number, day or cashier, and open its receipt to read or reprint it.
 * The filters and page live in the address bar, so a view can be bookmarked.
 *
 * Sales cannot be edited or deleted here or anywhere: a mistake is put right by
 * a refund (arriving in the next slice), never by changing the record.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace, auth } = ctx.services;
    const myId = auth.getState().user?.id ?? '';
    const canRefund = workspace.can('sales.refund');

    /** Opens a sale's receipt; people who may refund can refund or exchange from it. */
    const openSale = (/** @type {import('../../core/api/resources.js').SaleSummary} */ sale) =>
      void openSaleReceiptDialog({
        saleId: sale.id,
        invoiceNumber: sale.invoiceNumber,
        canRefund,
        branch: currentBranch(),
        onChanged: () => void load(),
        // An exchange: ring up the replacement at the till, noting what it replaces.
        onExchange: (note) =>
          void ctx.router.navigate(
            `/pos?exchange=${encodeURIComponent(note.creditNumber)}&invoice=${encodeURIComponent(note.invoiceNumber)}`,
          ),
      });

    const initialFrom = ctx.query.get('from') ?? '';
    const initialTo = ctx.query.get('to') ?? '';
    const state = {
      query: ctx.query.get('q') ?? '',
      from: DAY.test(initialFrom) ? initialFrom : '',
      to: DAY.test(initialTo) ? initialTo : '',
      mine: ctx.query.get('mine') === '1' && myId !== '',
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

    // ---- Controls ---------------------------------------------------------
    const search = createInput({
      label: 'Find a sale',
      hideLabel: true,
      type: 'search',
      icon: 'search',
      placeholder: 'Invoice number, for example INV-000123',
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

    const dateInput = (/** @type {string} */ label, /** @type {'from' | 'to'} */ field) =>
      createInput({
        label,
        type: /** @type {any} */ ('date'),
        value: state[field],
        onChange: (value) => {
          state[field] = DAY.test(value) ? value : '';
          // A range that runs backwards would return nothing: keep it sensible.
          if (state.from && state.to && state.from > state.to) {
            if (field === 'from') state.to = state.from;
            else state.from = state.to;
            from.input.value = state.from;
            to.input.value = state.to;
          }
          refilter();
        },
      });
    const from = dateInput('From', 'from');
    const to = dateInput('To', 'to');

    const whose = createSelect({
      label: 'Whose sales',
      hideLabel: true,
      options: [
        { value: 'all', label: 'Everyone' },
        { value: 'mine', label: 'Only my sales' },
      ],
      value: state.mine ? 'mine' : 'all',
      onChange: (value) => {
        state.mine = value === 'mine';
        refilter();
      },
    });

    const clear = createButton({
      label: 'Clear filters',
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        clearTimeout(searchTimer);
        Object.assign(state, { query: '', from: '', to: '', mine: false, page: 1 });
        search.input.value = '';
        from.input.value = '';
        to.input.value = '';
        whose.select.value = 'all';
        void load();
      },
    });

    const filtered = () => Boolean(state.query || state.from || state.to || state.mine);

    // ---- Results ----------------------------------------------------------
    const table = createTable({
      caption: 'Sales',
      loading: true,
      rowKey: (sale) => sale.id,
      onRowClick: openSale,
      columns: [
        {
          key: 'invoice',
          header: 'Invoice',
          render: (sale) =>
            h(
              'button',
              {
                type: 'button',
                class: 'sale-link',
                // The row is clickable too; this makes it reachable by keyboard.
                onClick: (/** @type {Event} */ event) => {
                  event.stopPropagation();
                  openSale(sale);
                },
              },
              sale.invoiceNumber,
            ),
        },
        {
          key: 'status',
          header: 'Status',
          render: (sale) => {
            if (sale.refundedCents <= 0) return '';
            return sale.refundedCents >= sale.totalCents
              ? createBadge({ label: 'Refunded', tone: 'neutral', dot: true })
              : createBadge({ label: 'Part refunded', tone: 'warning', dot: true });
          },
        },
        {
          key: 'when',
          header: 'Date',
          render: (sale) => when.format(new Date(sale.createdAt)),
        },
        { key: 'cashier', header: 'Cashier', render: (sale) => sale.cashierName ?? '-' },
        {
          key: 'items',
          header: 'Items',
          align: 'end',
          render: (sale) => String(sale.itemCount),
        },
        {
          key: 'vat',
          header: 'VAT',
          align: 'end',
          render: (sale) => formatMoney(sale.vatCents),
        },
        {
          key: 'total',
          header: 'Total',
          align: 'end',
          render: (sale) => formatMoney(sale.totalCents),
        },
      ],
    });

    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Sales pages',
      onChange: (page) => {
        state.page = page;
        void load();
        document.getElementById('main')?.focus({ preventScroll: false });
      },
    });
    pagination.el.hidden = true;

    const heading = h('p', { class: 'text-muted sales-branch' });
    const noBranch = createEmptyState({
      icon: 'store',
      title: 'No branch to show',
      description: 'You have not been given access to a branch yet.',
    });
    const page = h('div', { class: 'page' });

    const syncUrl = () => {
      const url = new URL(window.location.href);
      const set = (/** @type {string} */ key, /** @type {string} */ value) =>
        value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
      set('q', state.query);
      set('from', state.from);
      set('to', state.to);
      set('mine', state.mine ? '1' : '');
      set('page', state.page > 1 ? String(state.page) : '');
      window.history.replaceState(null, '', url);
    };

    async function load() {
      if (!branchId) return;
      const id = ++requestId;
      const forBranch = branchId;
      syncUrl();
      clear.hidden = !filtered();
      table.setLoading(true);
      table.setEmpty(
        filtered()
          ? {
              title: 'No sales match',
              description: 'Try a different invoice number or a wider range of dates.',
              icon: 'search-x',
            }
          : {
              title: 'No sales yet',
              description: 'Sales rung up at this branch will appear here.',
              icon: 'receipt',
            },
      );
      try {
        const result = await listSales(forBranch, {
          query: state.query,
          from: state.from,
          to: state.to,
          cashierId: state.mine ? myId : '',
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
          description: describeApiError(error, 'We could not load your sales.'),
          onRetry: () => void load(),
        });
      }
    }

    const renderPage = () => {
      const branch = currentBranch();
      heading.textContent = branch ? `Sales rung up at ${branch.name}.` : '';
      page.replaceChildren(
        createPageHeader({
          title: 'Sales',
          description: 'Every completed sale, with its receipt.',
        }),
        ...(branch
          ? [
              heading,
              h(
                'div',
                { class: 'sales-toolbar' },
                h('div', { class: 'sales-toolbar__search' }, search.el),
                from.el,
                to.el,
                whose.el,
                clear,
              ),
              h('div', { class: 'sales-content' }, table.el, pagination.el),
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
