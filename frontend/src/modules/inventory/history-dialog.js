import { h } from '../../core/dom/h.js';
import { listStockMovements, reverseStockMovement } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createModal } from '../../components/overlay/modal.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';
import { itemName, reasonLabel } from './stock-options.js';
import './inventory.css';

const PAGE_SIZE = 20;

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/** +5 / -2,5 with a real minus sign for the removals. */
function formatSigned(/** @type {number} */ quantity) {
  return `${quantity > 0 ? '+' : '−'}${formatQuantity(Math.abs(quantity))}`;
}

/**
 * Every stock movement for one item in one branch, newest first. History is
 * never edited: a mistake is undone with a reversal that appears as its own line.
 *
 * @param {{
 *   branch: { id: string, name: string },
 *   item: import('../../core/api/resources.js').StockItem,
 *   canAdjust: boolean,
 *   onChanged: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openStockHistoryDialog({ branch, item, canAdjust, onChanged }) {
  let changed = false;
  let page = 1;
  /** @type {import('../../core/api/resources.js').StockMovement[]} */
  let rows = [];

  const body = h('div', { class: 'history-body' });
  const more = createButton({
    label: 'Load older movements',
    onClick: () => {
      page += 1;
      void load(true);
    },
  });

  /** @param {import('../../core/api/resources.js').StockMovement} movement */
  const reverse = async (movement) => {
    const confirmed = await confirmDialog({
      title: 'Reverse this movement?',
      message: `This adds a new line that undoes ${formatSigned(movement.quantityDelta)}. The original line stays in the history.`,
      confirmLabel: 'Reverse movement',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await reverseStockMovement(movement.id);
      changed = true;
      toast.success('Movement reversed', { duration: 2500 });
      page = 1;
      await load(false);
    } catch (error) {
      toast.error('Could not reverse the movement', { message: describeApiError(error) });
    }
  };

  const table = createTable({
    caption: `Stock movements for ${itemName(item)}`,
    rowKey: (movement) => movement.id,
    empty: {
      title: 'No movements yet',
      description: 'Changes to this item will appear here.',
      icon: 'clipboard-list',
    },
    columns: [
      {
        key: 'when',
        header: 'When',
        render: (movement) => when.format(new Date(movement.createdAt)),
      },
      {
        key: 'change',
        header: 'Change',
        align: 'end',
        render: (movement) =>
          h(
            'span',
            { class: movement.quantityDelta > 0 ? 'qty qty--in' : 'qty qty--out' },
            formatSigned(movement.quantityDelta),
          ),
      },
      {
        key: 'after',
        header: 'Stock after',
        align: 'end',
        render: (movement) => formatQuantity(movement.quantityAfter),
      },
      {
        key: 'reason',
        header: 'Reason',
        render: (movement) =>
          h(
            'div',
            { class: 'person' },
            h('span', { class: 'person__name' }, reasonLabel(movement.reason)),
            movement.note ? h('span', { class: 'person__email' }, movement.note) : null,
            movement.actorName
              ? h('span', { class: 'person__email' }, `by ${movement.actorName}`)
              : null,
          ),
      },
      {
        key: 'actions',
        header: 'Actions',
        hideHeader: true,
        align: 'end',
        render: (movement) => {
          if (movement.reversed) return createBadge({ label: 'Reversed', tone: 'neutral' });
          if (movement.reason === 'reversal') {
            return createBadge({ label: 'Undoes an entry', tone: 'neutral' });
          }
          return canAdjust
            ? createButton({
                label: 'Reverse',
                size: 'sm',
                variant: 'ghost',
                onClick: () => void reverse(movement),
              })
            : null;
        },
      },
    ],
  });

  /** @param {boolean} append */
  async function load(append) {
    if (!append) body.replaceChildren(createLoadingRegion({ lines: 4, label: 'Loading history' }));
    try {
      const result = await listStockMovements(branch.id, {
        variantId: item.variantId,
        page,
        pageSize: PAGE_SIZE,
      });
      rows = append ? [...rows, ...result.items] : result.items;
      table.setRows(rows);
      more.hidden = rows.length >= result.total;
      body.replaceChildren(table.el, more);
    } catch (error) {
      body.replaceChildren(
        createErrorState({
          title: 'Could not load the history',
          description: describeApiError(error),
          onRetry: () => void load(false),
          compact: true,
        }),
      );
    }
  }

  void load(false);

  const modal = createModal({
    title: 'Stock history',
    description: `${itemName(item)} at ${branch.name}`,
    size: 'lg',
    content: body,
    footer: createButton({
      label: 'Close',
      variant: 'primary',
      onClick: () => modal.close('done'),
    }),
    onClose: () => {
      if (changed) onChanged();
    },
  });
  return modal.open();
}
