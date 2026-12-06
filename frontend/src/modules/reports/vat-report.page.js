import { exportVatReport, getVatReport } from '../../core/api/resources.js';
import { h } from '../../core/dom/h.js';
import { formatBps } from '../../core/format/percent.js';
import { formatMoney } from '../../core/format/money.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createTable } from '../../components/table/table.js';
import { createReportPage } from './report-shell.js';

const TREATMENT = { standard: 'Standard', zero_rated: 'Zero-rated', exempt: 'Exempt' };

/**
 * VAT: output VAT by tax category and rate, from the rate recorded on each sale, less VAT on
 * refunds. A working summary to help prepare a return, not a VAT201.
 */
export default createReportPage({
  title: 'VAT',
  description: 'VAT charged on sales, less VAT on refunds, by rate.',
  active: 'vat',
  period: true,
  fetch: (params) => getVatReport(/** @type {any} */ (params)),
  draw(report, { panel, tile }, params) {
    const t = report.totals;
    /** @param {(r: import('../../core/api/resources.js').VatAmounts) => number} pick */
    const col = (pick, /** @type {string} */ key, /** @type {string} */ header) => ({
      key,
      header,
      align: /** @type {const} */ ('end'),
      render: (/** @type {import('../../core/api/resources.js').VatAmounts} */ r) =>
        formatMoney(pick(r)),
    });
    return h(
      'div',
      { class: 'report-body' },
      h(
        'dl',
        { class: 'report-tiles' },
        tile(
          'VAT payable on sales',
          formatMoney(t.netVatCents),
          'VAT on sales less VAT on refunds',
        ),
        tile('Sales excl. VAT', formatMoney(t.netExclCents), 'After refunds'),
        tile('Sales incl. VAT', formatMoney(t.netInclCents), 'After refunds'),
        tile('VAT on refunds', formatMoney(t.refundsVatCents), 'Taken off the VAT above'),
      ),
      createAlert({
        tone: 'info',
        title: 'A working summary, not a VAT return',
        message:
          'This helps you prepare your VAT201. It shows VAT charged on sales only: purchase costs are recorded without VAT, so VAT you paid to suppliers (input VAT) is not here. Check the figures with your accountant before you submit.',
      }),
      panel(
        'vat-rates',
        'By tax category and rate',
        createTable({
          caption: 'VAT by tax category and rate',
          rowKey: (r) => `${r.category}|${r.treatment}|${r.rateBps}`,
          rows: report.byRate,
          empty: { title: 'No sales in this period', icon: 'chart-column' },
          columns: [
            {
              key: 'category',
              header: 'Tax category',
              render: (r) =>
                h(
                  'div',
                  { class: 'person' },
                  h('span', { class: 'person__name' }, r.category),
                  h(
                    'span',
                    { class: 'person__email' },
                    `${TREATMENT[r.treatment]}${r.treatment === 'standard' ? ` - ${formatBps(r.rateBps)}` : ''}`,
                  ),
                ),
            },
            col((r) => r.salesInclCents, 'sales', 'Sales incl. VAT'),
            col((r) => r.refundsInclCents, 'refunds', 'Refunds incl. VAT'),
            col((r) => r.netExclCents, 'excl', 'Net excl. VAT'),
            col((r) => r.netVatCents, 'vat', 'Net VAT'),
          ],
        }).el,
        () => exportVatReport(/** @type {any} */ (params)),
      ),
      h(
        'p',
        { class: 'text-muted report-note' },
        `Days are in the business's time zone (${report.period.timezone}). A refund counts on the day it was made, at the rate recorded on the original sale.`,
      ),
    );
  },
  exportAll: (params) => exportVatReport(/** @type {any} */ (params)),
});
