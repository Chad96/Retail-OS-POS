import { h, replaceChildren } from '../../core/dom/h.js';
import { getCostHistory, getPurchaseHistory } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { createButton } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' });
const SOURCE = { initial: 'First cost', manual: 'Edited by hand', purchase: 'Delivery' };

/**
 * A product's cost history (every change to its cost price, excluding VAT) and what has
 * been bought of it. Costs are sensitive, so this is only opened for people who may see them.
 *
 * @param {{ variantId: string, name: string }} options
 * @returns {Promise<string>}
 */
export function openCostHistoryDialog({ variantId, name }) {
  const content = h('div', null, createLoadingRegion({ lines: 4, label: 'Loading' }));
  const modal = createModal({
    title: `Cost history: ${name}`,
    description: 'Costs exclude VAT. Newest first.',
    size: 'lg',
    content,
    footer: [createButton({ label: 'Close', onClick: () => modal.close('cancel') })],
  });

  void (async () => {
    try {
      const [costs, purchases] = await Promise.all([
        getCostHistory(variantId, { pageSize: 50 }),
        getPurchaseHistory(variantId, { pageSize: 50 }),
      ]);
      replaceChildren(
        content,
        h('h3', { class: 'po-panel__title' }, 'Cost price changes'),
        costs.items.length === 0
          ? h('p', { class: 'text-muted' }, 'No changes recorded yet.')
          : table(
              'Cost price changes',
              ['When', 'From', 'To', 'Source', 'By'],
              costs.items.map((c) => [
                when.format(new Date(c.createdAt)),
                c.oldCostCents === null ? '-' : formatMoney(c.oldCostCents),
                formatMoney(c.newCostCents),
                c.goodsReceipt?.grnNumber
                  ? `${SOURCE[c.source]} (${c.goodsReceipt.grnNumber})`
                  : SOURCE[c.source],
                c.changedByName ?? '-',
              ]),
            ),
        h('h3', { class: 'po-panel__title' }, 'Purchases'),
        purchases.items.length === 0
          ? h('p', { class: 'text-muted' }, 'Nothing has been received yet.')
          : table(
              'Purchases',
              ['Received', 'Note', 'Supplier', 'Quantity', 'Unit cost'],
              purchases.items.map((p) => [
                day.format(new Date(`${p.receivedOn}T00:00:00`)),
                p.grnNumber,
                p.supplier.name,
                formatQuantity(p.quantity),
                formatMoney(p.unitCostCents),
              ]),
            ),
      );
    } catch (error) {
      replaceChildren(content, createAlert({ tone: 'danger', message: describeApiError(error) }));
    }
  })();

  return modal.open();
}

/**
 * @param {string} caption
 * @param {string[]} heads
 * @param {string[][]} rows
 */
function table(caption, heads, rows) {
  return h(
    'div',
    { class: 'po-table-wrap' },
    h(
      'table',
      { class: 'po-table' },
      h('caption', { class: 'sr-only' }, caption),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          heads.map((t) => h('th', { scope: 'col' }, t)),
        ),
      ),
      h(
        'tbody',
        null,
        rows.map((r) =>
          h(
            'tr',
            null,
            r.map((c) => h('td', null, c)),
          ),
        ),
      ),
    ),
  );
}
