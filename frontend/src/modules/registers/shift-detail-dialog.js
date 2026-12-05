import { getShift } from '../../core/api/resources.js';
import { h } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';
import '../pos/pos.css'; // the payment summary styles are shared
import './registers.css';
import { describeVariance } from './close-shift-dialog.js';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * One shift and the money in it: the float, what was taken and paid back in cash,
 * what should be in the drawer, and (once closed) what was counted. A cashier
 * is not shown the cash breakdown while the shift is open, so the count stays
 * honest; they get it all as soon as they close.
 *
 * @param {{ shiftId: string, registerName?: string }} options
 * @returns {Promise<string>}
 */
export function openShiftDetailDialog({ shiftId, registerName }) {
  const body = h('div', { class: 'dialog-form' }, createLoadingRegion({ lines: 6 }));
  const close = createButton({ label: 'Close', onClick: () => modal.close('close') });
  const modal = createModal({
    title: registerName ? `Shift on ${registerName}` : 'Shift',
    size: 'md',
    content: body,
    footer: close,
    initialFocus: close,
  });
  void load();
  return modal.open();

  async function load() {
    try {
      const shift = await getShift(shiftId);
      if (!modal.isOpen()) return;
      const t = shift.totals;
      const hidden = t.expectedCashCents === null;
      body.replaceChildren(
        h(
          'dl',
          { class: 'pay-summary' },
          row('Register', shift.register.name),
          row('Branch', shift.branch.name),
          row('Opened by', shift.openedByName ?? 'Unknown'),
          row('Opened', when.format(new Date(shift.openedAt))),
          row('Starting float', formatMoney(shift.openingFloatCents)),
          row('Sales', `${t.saleCount} (${formatMoney(t.salesTotalCents)})`),
          t.refundCount > 0 ? row('Refunds', String(t.refundCount)) : null,
          t.cashSalesCents !== null ? row('Cash taken', formatMoney(t.cashSalesCents)) : null,
          t.cardSalesCents !== null ? row('Card payments', formatMoney(t.cardSalesCents)) : null,
          t.cashRefundsCents !== null && t.cashRefundsCents > 0
            ? row('Cash paid back in refunds', formatMoney(-t.cashRefundsCents))
            : null,
          t.cardRefundsCents !== null && t.cardRefundsCents > 0
            ? row('Refunded to cards', formatMoney(t.cardRefundsCents))
            : null,
          t.expectedCashCents !== null
            ? row(
                'Should be in the drawer',
                formatMoney(t.expectedCashCents),
                'pay-summary__row--due',
              )
            : null,
          shift.status === 'closed' && shift.countedCents !== null
            ? row('Counted', formatMoney(shift.countedCents))
            : null,
          shift.status === 'closed' && shift.varianceCents !== null
            ? row('Difference', describeVariance(shift.varianceCents))
            : null,
          shift.closedAt
            ? row(
                'Closed',
                `${when.format(new Date(shift.closedAt))}${shift.closedByName ? ` by ${shift.closedByName}` : ''}`,
              )
            : null,
        ),
        hidden && shift.status === 'open'
          ? h(
              'p',
              { class: 'text-muted' },
              'The cash figures appear once you have counted the drawer and closed the register.',
            )
          : null,
        shift.varianceReason
          ? h('p', null, `Reason for the difference: ${shift.varianceReason}`)
          : null,
        shift.closingNote ? h('p', null, `Note: ${shift.closingNote}`) : null,
        shift.reviewRequired
          ? createBadge({ label: 'Needs review', tone: 'warning', dot: true })
          : null,
      );
    } catch (error) {
      if (!modal.isOpen()) return;
      body.replaceChildren(
        createErrorState({
          title: 'We could not load this shift',
          description: describeApiError(error, 'Check your connection and try again.'),
          onRetry: () => {
            body.replaceChildren(createLoadingRegion({ lines: 6 }));
            void load();
          },
          compact: true,
        }),
      );
    }
  }
}

/** @param {string} term @param {string} value @param {string} [className] */
function row(term, value, className) {
  return h(
    'div',
    { class: ['pay-summary__row', className] },
    h('dt', null, term),
    h('dd', { class: 'tabular-nums' }, value),
  );
}
