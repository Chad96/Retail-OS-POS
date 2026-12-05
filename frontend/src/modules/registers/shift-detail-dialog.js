import { getShift, reviewShift } from '../../core/api/resources.js';
import { h, replaceChildren, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createInput } from '../../components/form/input.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import '../pos/pos.css'; // the payment summary styles are shared
import './registers.css';
import { describeVariance } from './close-shift-dialog.js';
import { canPrintReport } from './report-format.js';
import { printShiftReport } from './shift-report.js';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

const KIND_LABEL = { cash_in: 'Cash in', cash_out: 'Cash out', payout: 'Paid out' };

/**
 * One shift and the money in it: the float, what was taken and paid back in cash,
 * cash in and out, what should be in the drawer, and (once closed) what was
 * counted. A cashier is not shown the cash breakdown while the shift is open, so
 * the count stays honest; they get it all as soon as they close.
 *
 * Managers can also record their review of a close the server flagged, and
 * anyone who can see the figures can print the end-of-day report.
 *
 * @param {{
 *   shiftId: string,
 *   registerName?: string,
 *   canManage?: boolean,
 *   onChanged?: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openShiftDetailDialog({ shiftId, registerName, canManage = false, onChanged }) {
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

      // The null-safe helper: several of these parts are absent for some shifts.
      replaceChildren(
        body,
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
          t.cashInCents > 0 ? row('Cash in', formatMoney(t.cashInCents)) : null,
          t.cashOutCents > 0 ? row('Cash out and payouts', formatMoney(-t.cashOutCents)) : null,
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
        shift.movements.length > 0
          ? h(
              'section',
              { class: 'shift-movements' },
              h('h3', { class: 'shift-movements__title' }, 'Cash in and out'),
              h(
                'ul',
                { class: 'shift-movements__list' },
                shift.movements.map((m) =>
                  h(
                    'li',
                    { class: 'shift-movements__row' },
                    h(
                      'div',
                      null,
                      h('strong', null, `${KIND_LABEL[m.kind]} `),
                      h(
                        'span',
                        { class: 'tabular-nums' },
                        formatMoney(m.kind === 'cash_in' ? m.amountCents : -m.amountCents),
                      ),
                      h(
                        'span',
                        { class: 'text-muted shift-movements__meta' },
                        `${m.reason} - ${when.format(new Date(m.createdAt))}${m.recordedByName ? ` by ${m.recordedByName}` : ''}${m.approvedByName ? `, approved by ${m.approvedByName}` : ''}`,
                      ),
                    ),
                  ),
                ),
              ),
            )
          : null,
        reviewSection(shift),
      );

      const footer = [close];
      if (canPrintReport(shift)) {
        footer.push(
          createButton({
            label: 'Print report',
            icon: 'printer',
            variant: 'primary',
            onClick: () => void printShiftReport(shift),
          }),
        );
      }
      modal.setFooter(footer);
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

  /**
   * A close flagged for a large difference: who reviewed it, or the form for a manager to do so.
   * @param {import('../../core/api/resources.js').ShiftDetail} shift
   */
  function reviewSection(shift) {
    if (!shift.reviewRequired) return null;
    if (shift.reviewedAt) {
      return h(
        'section',
        { class: 'shift-review' },
        createBadge({ label: 'Reviewed', tone: 'success', dot: true }),
        h(
          'p',
          null,
          `Reviewed by ${shift.reviewedByName ?? 'a manager'} on ${when.format(new Date(shift.reviewedAt))}.`,
          shift.reviewNote ? ` ${shift.reviewNote}` : '',
        ),
      );
    }
    if (!canManage) {
      return h(
        'section',
        { class: 'shift-review' },
        createBadge({ label: 'Needs review', tone: 'warning', dot: true }),
        h('p', { class: 'text-muted' }, 'A manager will look at this difference.'),
      );
    }
    const formId = uniqueId('review-form');
    const note = createInput({
      label: 'Review note (optional)',
      hint: 'What you found out, for the record.',
      autocomplete: 'off',
      attrs: { maxlength: 500 },
    });
    const alertSlot = h('div', { 'aria-live': 'polite' });
    const submit = createButton({
      label: 'Mark as reviewed',
      variant: 'primary',
      type: 'submit',
      size: 'sm',
    });
    return h(
      'form',
      {
        id: formId,
        class: 'shift-review',
        novalidate: true,
        onSubmit: async (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
          alertSlot.replaceChildren();
          setButtonLoading(submit, true);
          try {
            const text = note.getValue().trim();
            await reviewShift(shift.id, text ? { note: text } : {});
            toast.success('Marked as reviewed');
            onChanged?.();
            await load();
          } catch (error) {
            setButtonLoading(submit, false);
            alertSlot.replaceChildren(
              createAlert({ tone: 'danger', message: describeApiError(error) }),
            );
          }
        },
      },
      createBadge({ label: 'Needs review', tone: 'warning', dot: true }),
      h(
        'p',
        { class: 'text-muted' },
        'The difference is larger than this register allows without a review.',
      ),
      alertSlot,
      note.el,
      submit,
    );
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
