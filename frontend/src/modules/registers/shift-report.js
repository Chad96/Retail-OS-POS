import { h } from '../../core/dom/h.js';
import { printSlip, preferredPaperWidth } from '../sales/receipt.js';
import '../sales/receipt.css';
import { buildShiftReport } from './report-format.js';

/**
 * The end-of-day report for a shift, as a thermal-roll style slip (the same paper
 * and print path as a receipt). Reads as a sum down to what should be in the
 * drawer, then what was counted and the difference.
 *
 * @param {import('../../core/api/resources.js').ShiftDetail} shift
 * @param {{ width?: import('../sales/receipt-format.js').PaperWidth }} [options]
 */
export function createShiftReport(shift, { width = '80mm' } = {}) {
  const r = buildShiftReport(shift);
  const row = (/** @type {string} */ label, /** @type {string} */ value, strong = false) =>
    h(
      'div',
      { class: ['receipt__row', strong && 'receipt__row--strong'] },
      h('span', null, label),
      h('span', { class: 'tabular-nums' }, value),
    );

  return h(
    'article',
    { class: ['receipt', `receipt--${width}`], 'aria-label': `${r.title}: ${r.register}` },
    h(
      'header',
      { class: 'receipt__head' },
      h('h2', { class: 'receipt__business' }, r.business),
      r.vatNumber ? h('p', null, `VAT no. ${r.vatNumber}`) : null,
      h('p', null, r.branch),
      r.address ? h('p', null, r.address) : null,
      r.phone ? h('p', null, r.phone) : null,
    ),
    h('p', { class: 'receipt__title' }, r.title),
    h(
      'div',
      { class: 'receipt__meta' },
      row('Register', r.register),
      r.openedBy ? row('Opened by', r.openedBy) : null,
      row('Opened', r.opened),
      r.closed ? row('Closed', r.closed) : null,
      r.closedBy && r.closedBy !== r.openedBy ? row('Closed by', r.closedBy) : null,
      row('Sales', r.sales),
      r.refunds ? row('Refunds', r.refunds) : null,
    ),
    h(
      'div',
      { class: 'receipt__totals' },
      r.lines.map((line) => row(line.label, line.value, line.strong)),
      r.reason ? h('p', { class: 'receipt__sub' }, `Reason: ${r.reason}`) : null,
      r.note ? h('p', { class: 'receipt__sub' }, `Note: ${r.note}`) : null,
      r.review ? h('p', { class: 'receipt__sub' }, r.review) : null,
    ),
    r.movements.length > 0
      ? h(
          'ul',
          { class: 'receipt__lines' },
          r.movements.map((m) =>
            h(
              'li',
              { class: 'receipt__line' },
              row(m.label, m.amount),
              h('div', { class: 'receipt__sub' }, m.reason),
              h(
                'div',
                { class: 'receipt__sub' },
                `${m.at}${m.by ? ` by ${m.by}` : ''}${m.approvedBy ? `, approved by ${m.approvedBy}` : ''}`,
              ),
            ),
          ),
        )
      : null,
    r.cardSales !== null || r.cardRefunds !== null
      ? h(
          'div',
          { class: 'receipt__payments' },
          h('p', { class: 'receipt__sub' }, 'Not in the drawer:'),
          r.cardSales !== null ? row('Card payments', r.cardSales) : null,
          r.cardRefunds !== null ? row('Refunded to cards', r.cardRefunds) : null,
        )
      : null,
    h('p', { class: 'receipt__thanks' }, 'End of report'),
  );
}

/**
 * Prints a shift's report through the browser's print dialog, on the paper size
 * the device last chose for receipts.
 *
 * @param {import('../../core/api/resources.js').ShiftDetail} shift
 */
export const printShiftReport = (shift) =>
  printSlip((width) => createShiftReport(shift, { width }), preferredPaperWidth());
