import { h, uniqueId } from '../../core/dom/h.js';
import { listCategories, listStocktakes, startStocktake } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import { validateText } from '../../core/forms/validators.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { createModal } from '../../components/overlay/modal.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';
import '../products/products.css'; // shared toolbar and badge-row styles
import { createInventoryNav } from './inventory-nav.js';
import './inventory.css';

const PAGE_SIZE = 25;
const STATUSES = /** @type {const} */ (['all', 'counting', 'completed', 'cancelled']);

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/** @param {import('../../core/api/resources.js').Stocktake['status']} status */
export function stocktakeStatusBadge(status) {
  if (status === 'counting') return createBadge({ label: 'Counting', tone: 'warning', dot: true });
  if (status === 'completed')
    return createBadge({ label: 'Completed', tone: 'success', dot: true });
  return createBadge({ label: 'Cancelled', tone: 'neutral', dot: true });
}

/**
 * Stocktakes for the branch chosen in the branch switcher.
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
        { value: 'all', label: 'All stocktakes' },
        { value: 'counting', label: 'Counting now' },
        { value: 'completed', label: 'Completed' },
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
      caption: 'Stocktakes',
      loading: true,
      rowKey: (take) => take.id,
      onRowClick: (take) => void ctx.router.navigate(`/inventory/stocktakes/${take.id}`),
      columns: [
        {
          key: 'name',
          header: 'Stocktake',
          render: (take) =>
            h(
              'div',
              { class: 'person' },
              h(
                'a',
                { class: 'person__name', href: `/inventory/stocktakes/${take.id}` },
                take.name,
              ),
              h(
                'span',
                { class: 'person__email' },
                take.category ? `Category: ${take.category.name}` : 'All tracked items',
              ),
            ),
        },
        { key: 'status', header: 'Status', render: (take) => stocktakeStatusBadge(take.status) },
        {
          key: 'started',
          header: 'Started',
          render: (take) =>
            h(
              'div',
              { class: 'person' },
              h('span', null, when.format(new Date(take.startedAt))),
              take.startedByName
                ? h('span', { class: 'person__email' }, `by ${take.startedByName}`)
                : null,
            ),
        },
      ],
    });

    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Stocktakes pages',
      onChange: (page) => {
        state.page = page;
        void load();
        document.getElementById('main')?.focus({ preventScroll: false });
      },
    });
    pagination.el.hidden = true;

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
          ? { title: 'No stocktakes match', description: 'Try another status.', icon: 'search-x' }
          : {
              title: 'No stocktakes yet',
              description:
                'A stocktake checks your real counts against the system and fixes the differences.',
              icon: 'clipboard-list',
            },
      );
      try {
        const result = await listStocktakes(forBranch, {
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
          description: describeApiError(error, 'We could not load your stocktakes.'),
          onRetry: () => void load(),
        });
      }
    }

    const renderPage = () => {
      const branch = currentBranch();
      heading.textContent = branch ? `Stocktakes at ${branch.name}.` : '';
      page.replaceChildren(
        createPageHeader({
          title: 'Inventory',
          description: 'How much you have of each item, branch by branch.',
          actions:
            canAdjust && branch
              ? createButton({
                  label: 'Start stocktake',
                  icon: 'plus',
                  variant: 'primary',
                  onClick: () =>
                    void openStartDialog({
                      branch,
                      onStarted: (id) => void ctx.router.navigate(`/inventory/stocktakes/${id}`),
                    }),
                })
              : null,
        }),
        createInventoryNav('stocktakes'),
        ...(branch
          ? [heading, toolbar, h('div', { class: 'stock-content' }, table.el, pagination.el)]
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

/**
 * @param {{ branch: { id: string, name: string }, onStarted: (id: string) => void }} options
 */
async function openStartDialog({ branch, onStarted }) {
  const formId = uniqueId('stocktake-form');
  /** @type {import('../../core/api/resources.js').Category[]} */
  let categories = [];
  try {
    categories = await listCategories();
  } catch {
    // Counting everything still works without the category list.
  }

  const today = new Date().toISOString().slice(0, 10);
  const name = createInput({
    label: 'Name',
    value: `Stocktake ${today}`,
    hint: 'So you can recognise it later, for example "End of month".',
    autocomplete: 'off',
  });
  const category = createSelect({
    label: 'What to count',
    options: [
      { value: '', label: 'All tracked items' },
      ...categories.map((c) => ({ value: c.id, label: `Only ${c.name}` })),
    ],
    value: '',
  });
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Start counting', variant: 'primary', type: 'submit' })
  );

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();
        const error = validateText(name.getValue(), 'a name', { max: 80 });
        name.setError(error);
        if (error) {
          name.focus();
          return;
        }
        setButtonLoading(save, true);
        try {
          const created = await startStocktake({
            branchId: branch.id,
            name: name.getValue().trim(),
            categoryId: category.getValue() || null,
          });
          toast.success('Stocktake started', { duration: 2500 });
          modal.close('started');
          onStarted(created.id);
        } catch (failure) {
          setButtonLoading(save, false);
          if (!applyApiFieldErrors(failure, { name })) {
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(failure) }));
          }
        }
      },
    },
    alertSlot,
    name.el,
    category.el,
  );

  const modal = createModal({
    title: 'Start a stocktake',
    description: `Count what is really on the shelves at ${branch.name}, then apply the differences.`,
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: name.input,
  });
  save.setAttribute('form', formId);
  return modal.open();
}
