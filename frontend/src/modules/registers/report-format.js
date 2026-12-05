import { formatMoney } from '../../core/format/money.js';
import { formatReceiptTime } from '../sales/receipt-format.js';

/**
 * What the end-of-day report says, worked out from a shift. It only ARRANGES the
 * server's stored figures for printing; nothing is recalculated here.
 *
 * Amounts that reduce the drawer are shown negative, so the report reads as a sum
 * down to "should be in the drawer", then what was counted and the difference.
 */

const KIND_LABEL = {
  cash_in: 'Cash in',
  cash_out: 'Cash out',
  payout: 'Paid out',
};

/** "R 5,00 short", "R 5,00 over" or "Exactly right". */
export function describeDifference(/** @type {number} */ varianceCents) {
  if (varianceCents === 0) return 'Exactly right';
  return `${formatMoney(Math.abs(varianceCents))} ${varianceCents < 0 ? 'short' : 'over'}`;
}

/**
 * Whether a report can be produced for this shift by this person: a closed shift,
 * or any shift whose cash figures they are allowed to see (managers).
 *
 * @param {import('../../core/api/resources.js').ShiftDetail} shift
 */
export function canPrintReport(shift) {
  return shift.status === 'closed' || shift.totals.expectedCashCents !== null;
}

/**
 * @param {import('../../core/api/resources.js').ShiftDetail} shift
 */
export function buildShiftReport(shift) {
  const t = shift.totals;
  const tz = shift.header.timezone;
  const open = shift.status === 'open';

  /** @type {Array<{ label: string, value: string, strong?: boolean }>} */
  const lines = [{ label: 'Starting float', value: formatMoney(shift.openingFloatCents) }];
  if (t.cashSalesCents !== null)
    lines.push({ label: 'Cash taken in sales', value: formatMoney(t.cashSalesCents) });
  if (t.cashRefundsCents !== null && t.cashRefundsCents > 0) {
    lines.push({ label: 'Cash paid back in refunds', value: formatMoney(-t.cashRefundsCents) });
  }
  if (t.cashInCents > 0) lines.push({ label: 'Cash in', value: formatMoney(t.cashInCents) });
  if (t.cashOutCents > 0)
    lines.push({ label: 'Cash out and payouts', value: formatMoney(-t.cashOutCents) });
  if (t.expectedCashCents !== null) {
    lines.push({
      label: 'Should be in the drawer',
      value: formatMoney(t.expectedCashCents),
      strong: true,
    });
  }
  if (shift.countedCents !== null)
    lines.push({ label: 'Counted', value: formatMoney(shift.countedCents) });
  if (shift.varianceCents !== null) {
    lines.push({
      label: 'Difference',
      value: describeDifference(shift.varianceCents),
      strong: true,
    });
  }

  return {
    title: open ? 'Shift report (still open)' : 'End-of-day report',
    business: shift.header.businessName,
    vatNumber: shift.header.vatNumber,
    branch: shift.branch.name,
    address: shift.header.branchAddress,
    phone: shift.header.branchPhone,
    register: shift.register.name,
    openedBy: shift.openedByName,
    opened: formatReceiptTime(shift.openedAt, tz),
    closedBy: shift.closedByName,
    closed: shift.closedAt ? formatReceiptTime(shift.closedAt, tz) : null,
    sales: `${t.saleCount} sales, ${formatMoney(t.salesTotalCents)}`,
    refunds: t.refundCount > 0 ? `${t.refundCount} refund${t.refundCount === 1 ? '' : 's'}` : null,
    // Card money is shown for reference: it never touches the drawer.
    cardSales: t.cardSalesCents !== null ? formatMoney(t.cardSalesCents) : null,
    cardRefunds:
      t.cardRefundsCents !== null && t.cardRefundsCents > 0
        ? formatMoney(t.cardRefundsCents)
        : null,
    lines,
    movements: shift.movements.map((m) => ({
      label: KIND_LABEL[m.kind],
      amount: formatMoney(m.kind === 'cash_in' ? m.amountCents : -m.amountCents),
      reason: m.reason,
      by: m.recordedByName,
      approvedBy: m.approvedByName,
      at: formatReceiptTime(m.createdAt, tz),
    })),
    reason: shift.varianceReason,
    note: shift.closingNote,
    review: shift.reviewRequired
      ? shift.reviewedAt
        ? `Reviewed by ${shift.reviewedByName ?? 'a manager'}${shift.reviewNote ? `: ${shift.reviewNote}` : ''}`
        : 'Needs a manager review'
      : null,
  };
}
