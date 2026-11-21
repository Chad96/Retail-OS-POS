import { h } from '../../core/dom/h.js';
import {
  cancelStocktake,
  completeStocktake,
  getStocktake,
  listStocktakeLines,
  recordStocktakeCount,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatQuantity, parseQuantity, quantityForInput } from '../../core/format/quantity.js';
import { createButton } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { icon } from '../../components/icon/icon.js';
import { toast } from '../../components/toast/toast.js';
import '../products/products.css';
import { unitLabel } from '../products/catalogue-options.js';
import { itemName } from './stock-options.js';
import { stocktakeStatusBadge } from './stocktakes.page.js';
import './inventory.css';

const PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 300;

/** +3 / -2,5 with a real minus sign; "-" when there is nothing to compare. */
function formatDifference(/** @type {number | null} */ variance) {
  if (variance === null) return '-';
  if (variance === 0) return '0';
  return `${variance > 0 ? '+' : '−'}${formatQuantity(Math.abs(variance))}`;
}

/**
 * One stocktake. While counting, enter what you counted for each item; the
 * system remembers what it expected at that moment. Completing applies only
 * the differences found, as stock movements that appear in each item's history.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canAdjust = workspace.can('inventory.adjust');
    const stocktakeId = ctx.params.stocktakeId;
    let destroyed = false;

    const root = h('div', { class: 'page' });
    outlet.append(root);

    const backLink = h(
      'a',
      { class: 'back-link', href: '/inventory/stocktakes' },
      icon('arrow-left', { size: 14 }),
      'All stocktakes',
    );

    async function load() {
      root.replaceChildren(backLink, createLoadingRegion({ lines: 5, label: 'Loading stocktake' }));
      try {
        const take = await getStocktake(stocktakeId);
        if (destroyed) return;
        renderTake(take);
      } catch (error) {
        if (destroyed) return;
        const missing = error instanceof Error && 'status' in error && error.status === 404;
        root.replaceChildren(
          backLink,
          createErrorState({
            title: missing ? 'Stocktake not found' : 'Could not load this stocktake',
            description: missing
              ? 'It may belong to a branch you cannot use, or a different business.'
              : describeApiError(error),
            onRetry: missing ? undefined : () => void load(),
          }),
        );
      }
    }

    /** @param {import('../../core/api/resources.js').StocktakeDetail} take */
    function renderTake(take) {
      const counting = take.status === 'counting';
      const editable = counting && canAdjust;
      let progress = take.progress;
      let requestId = 0;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let searchTimer;

      const state = {
        query: '',
        filter: /** @type {'all' | 'uncounted' | 'variance'} */ (counting ? 'all' : 'variance'),
        page: 1,
      };

      const progressText = h('p', { class: 'stocktake-progress', 'aria-live': 'polite' });
      const renderProgress = () => {
        progressText.textContent = counting
          ? `${progress.counted} of ${progress.total} counted - ${progress.withVariance} with a difference`
          : `${progress.counted} of ${progress.total} counted - ${progress.withVariance} adjusted`;
      };
      renderProgress();

      const refreshProgress = async () => {
        try {
          progress = (await getStocktake(stocktakeId)).progress;
          renderProgress();
        } catch {
          // The count itself was saved; the summary will catch up next time.
        }
      };

      /** @type {HTMLInputElement[]} */
      let inputs = [];

      /** @param {import('../../core/api/resources.js').StocktakeLine} line */
      const countCell = (line) => {
        if (!editable) {
          return line.counted === null ? '-' : formatQuantity(line.counted);
        }
        const input = createInput({
          label: `Counted ${itemName(line)}`,
          hideLabel: true,
          inputMode: 'decimal',
          autocomplete: 'off',
          placeholder: 'Count',
          value: line.counted === null ? '' : quantityForInput(line.counted),
        });
        const field = input.input;
        inputs.push(field);
        let lastSaved = line.counted === null ? '' : quantityForInput(line.counted);

        const save = async () => {
          const raw = input.getValue().trim();
          if (raw === lastSaved) return;
          /** @type {number | null} */
          let counted = null;
          if (raw !== '') {
            const parsed = parseQuantity(raw);
            if (!parsed.ok) {
              input.setError(parsed.message);
              return;
            }
            counted = parsed.quantity;
          }
          input.setError(null);
          try {
            const result = await recordStocktakeCount(stocktakeId, line.variantId, counted);
            lastSaved = raw;
            line.counted = counted;
            line.expected = result.expected;
            line.variance = result.variance;
            const row = field.closest('tr');
            const expectedCell = row?.querySelector('[data-cell="expected"]');
            const differenceCell = row?.querySelector('[data-cell="difference"]');
            if (expectedCell) {
              expectedCell.textContent =
                result.expected === null ? '-' : formatQuantity(result.expected);
            }
            if (differenceCell) {
              differenceCell.textContent = formatDifference(result.variance);
              differenceCell.className =
                result.variance === null || result.variance === 0
                  ? 'qty'
                  : result.variance > 0
                    ? 'qty qty--in'
                    : 'qty qty--out';
            }
            void refreshProgress();
          } catch (error) {
            input.setError(describeApiError(error));
          }
        };

        field.addEventListener('change', () => void save());
        field.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          void save().then(() => {
            const next = inputs[inputs.indexOf(field) + 1];
            (next ?? field).focus();
          });
        });
        return input.el;
      };

      const table = createTable({
        caption: `Items in ${take.name}`,
        loading: true,
        rowKey: (line) => line.variantId,
        columns: [
          {
            key: 'item',
            header: 'Item',
            render: (line) =>
              h(
                'div',
                { class: 'person' },
                h('span', { class: 'person__name' }, itemName(line)),
                h(
                  'span',
                  { class: 'person__email' },
                  `${line.sku} - counted in ${unitLabel(line.unit).toLowerCase()}`,
                ),
              ),
          },
          {
            key: 'expected',
            header: 'Expected',
            align: 'end',
            render: (line) =>
              h(
                'span',
                { 'data-cell': 'expected' },
                line.expected === null ? '-' : formatQuantity(line.expected),
              ),
          },
          { key: 'counted', header: 'Counted', align: 'end', render: countCell },
          {
            key: 'difference',
            header: 'Difference',
            align: 'end',
            render: (line) =>
              h(
                'span',
                {
                  'data-cell': 'difference',
                  class:
                    line.variance === null || line.variance === 0
                      ? 'qty'
                      : line.variance > 0
                        ? 'qty qty--in'
                        : 'qty qty--out',
                },
                formatDifference(line.variance),
              ),
          },
        ],
      });

      const pagination = createPagination({
        page: 1,
        pageSize: PAGE_SIZE,
        total: 0,
        label: 'Stocktake items pages',
        onChange: (page) => {
          state.page = page;
          void loadLines();
          document.getElementById('main')?.focus({ preventScroll: false });
        },
      });
      pagination.el.hidden = true;

      async function loadLines() {
        const id = ++requestId;
        inputs = [];
        table.setLoading(true);
        table.setEmpty(
          state.filter === 'all' && state.query === ''
            ? { title: 'Nothing to show', icon: 'inbox' }
            : {
                title: 'No items match',
                description: 'Try another filter or search.',
                icon: 'search-x',
              },
        );
        try {
          const result = await listStocktakeLines(stocktakeId, {
            query: state.query,
            filter: state.filter,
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
            description: describeApiError(error, 'We could not load the items.'),
            onRetry: () => void loadLines(),
          });
        }
      }

      const search = createInput({
        label: 'Search items',
        hideLabel: true,
        type: 'search',
        icon: 'search',
        placeholder: 'Search by name, SKU or barcode',
        autocomplete: 'off',
      });
      search.input.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          state.query = search.getValue().trim();
          state.page = 1;
          void loadLines();
        }, SEARCH_DELAY_MS);
      });
      const filter = createSelect({
        label: 'Show',
        hideLabel: true,
        options: [
          { value: 'all', label: 'All items' },
          { value: 'uncounted', label: 'Not counted yet' },
          { value: 'variance', label: 'With a difference' },
        ],
        value: state.filter,
        onChange: (value) => {
          state.filter = /** @type {typeof state.filter} */ (value);
          state.page = 1;
          void loadLines();
        },
      });

      const complete = async () => {
        const notCounted = progress.total - progress.counted;
        const lines = [
          progress.withVariance === 0
            ? 'No differences were found, so no stock will change.'
            : `${progress.withVariance} ${progress.withVariance === 1 ? 'item has' : 'items have'} a difference. Stock will be adjusted by exactly that difference, and each change appears in the item's history.`,
          notCounted > 0
            ? `${notCounted} ${notCounted === 1 ? 'item was' : 'items were'} not counted and will be left as they are.`
            : null,
          'This cannot be undone.',
        ].filter(Boolean);
        const confirmed = await confirmDialog({
          title: 'Finish this stocktake?',
          message: lines.join(' '),
          confirmLabel: 'Finish and adjust stock',
        });
        if (!confirmed) return;
        try {
          const result = await completeStocktake(stocktakeId);
          toast.success('Stocktake completed', {
            message: `${result.adjusted} adjusted, ${result.unchanged} matched, ${result.uncounted} not counted.`,
            duration: 4000,
          });
          void load();
        } catch (error) {
          toast.error('Could not finish the stocktake', { message: describeApiError(error) });
        }
      };

      const cancel = async () => {
        const confirmed = await confirmDialog({
          title: 'Cancel this stocktake?',
          message: 'The counts you entered are discarded and no stock changes.',
          confirmLabel: 'Cancel stocktake',
          tone: 'danger',
        });
        if (!confirmed) return;
        try {
          await cancelStocktake(stocktakeId);
          toast.success('Stocktake cancelled', { duration: 2500 });
          void load();
        } catch (error) {
          toast.error('Could not cancel the stocktake', { message: describeApiError(error) });
        }
      };

      root.replaceChildren(
        backLink,
        createPageHeader({
          title: take.name,
          description: `${take.branch.name} - ${take.category ? take.category.name : 'all tracked items'}`,
          actions: editable
            ? [
                createButton({
                  label: 'Finish stocktake',
                  icon: 'check',
                  variant: 'primary',
                  onClick: () => void complete(),
                }),
                createButton({
                  label: 'Cancel stocktake',
                  variant: 'danger',
                  onClick: () => void cancel(),
                }),
              ]
            : null,
        }),
        h(
          'div',
          { class: 'detail-stack' },
          h('div', { class: 'stocktake-status' }, stocktakeStatusBadge(take.status), progressText),
          counting
            ? h(
                'p',
                { class: 'text-muted' },
                'Enter what you counted and press Enter to save and move to the next item. Items you leave empty are not changed.',
              )
            : null,
          h(
            'div',
            { class: 'toolbar toolbar--two', role: 'search' },
            h('div', { class: 'toolbar__search' }, search.el),
            filter.el,
          ),
          h('div', { class: 'stock-content' }, table.el, pagination.el),
        ),
      );
      void loadLines();
    }

    void load();
    return () => {
      destroyed = true;
    };
  },
};
