import {
  exportRegisterReconciliation,
  getRegisterReconciliation,
} from '../../core/api/resources.js';
import { h } from '../../core/dom/h.js';
import { formatDate } from '../../core/format/date.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createTable } from '../../components/table/table.js';
import { createReportPage } from './report-shell.js';

/** @param {number | null} cents */
const signed = (cents) =>
  cents === null ? '-' : cents > 0 ? `+${formatMoney(cents)}` : formatMoney(cents);

/**
 * Register reconciliation across shifts: what each drawer should have held, what was counted,
 * and the difference, with flagged closes that still need a manager's review.
 */
export default createReportPage({
  title: 'Register reconciliation',
  description: 'Expected cash against counted cash for every shift.',
  active: 'registers',
  period: true,
  fetch: (params) => getRegisterReconciliation(/** @type {any} */ (params)),
  draw(report, { panel, tile }, params) {
    const t = report.totals;
    return h(
      'div',
      { class: 'report-body' },
      h(
        'dl',
        { class: 'report-tiles' },
        tile('Shifts', String(t.shifts), `${t.closedShifts} closed, ${t.openShifts} open`),
        tile('Balanced', String(t.balancedShifts), 'Counted exactly as expected'),
        tile('Cash short', formatMoney(t.shortCents), 'Counted less than expected'),
        tile('Cash over', formatMoney(t.overCents), 'Counted more than expected'),
        tile('Net difference', signed(t.netVarianceCents)),
        tile('Awaiting review', String(t.awaitingReview), `${t.flaggedShifts} flagged in total`),
      ),
      t.awaitingReview > 0
        ? createAlert({
            tone: 'warning',
            title: 'Closes waiting for a manager',
            message: `${t.awaitingReview} ${t.awaitingReview === 1 ? 'shift closed' : 'shifts closed'} with a difference beyond the register's limit and ${t.awaitingReview === 1 ? 'has' : 'have'} not been reviewed yet. Review them under Registers.`,
          })
        : null,
      report.truncated
        ? createAlert({
            tone: 'info',
            message:
              'Only the latest 500 shifts are listed. The tiles above count every shift. Choose a shorter period or one branch to see the rest.',
          })
        : null,
      panel(
        'rc-shifts',
        'Shifts',
        createTable({
          caption: 'Shifts opened in this period',
          rowKey: (s) => s.shiftId,
          rows: report.shifts,
          empty: { title: 'No shifts in this period', icon: 'chart-column' },
          columns: [
            {
              key: 'shift',
              header: 'Shift',
              render: (s) =>
                h(
                  'div',
                  { class: 'person' },
                  h('span', { class: 'person__name' }, `${s.registerName} - ${s.branchName}`),
                  h(
                    'span',
                    { class: 'person__email' },
                    `${s.openedBy || 'Unknown'}, ${formatDate(s.openedAt, { withTime: true })}`,
                  ),
                ),
            },
            {
              key: 'expected',
              header: 'Expected',
              align: 'end',
              render: (s) => formatMoney(s.expectedCents),
            },
            {
              key: 'counted',
              header: 'Counted',
              align: 'end',
              render: (s) => (s.countedCents === null ? '-' : formatMoney(s.countedCents)),
            },
            {
              key: 'difference',
              header: 'Difference',
              align: 'end',
              render: (s) =>
                h(
                  'div',
                  null,
                  signed(s.varianceCents),
                  s.varianceReason
                    ? h('div', { class: 'text-muted report-note' }, s.varianceReason)
                    : null,
                ),
            },
            {
              key: 'status',
              header: 'Status',
              render: (s) =>
                s.status === 'open'
                  ? createBadge({ label: 'Open', tone: 'info' })
                  : s.reviewRequired
                    ? createBadge({
                        label: s.reviewed ? 'Reviewed' : 'Needs review',
                        tone: s.reviewed ? 'success' : 'warning',
                      })
                    : createBadge({
                        label: s.varianceCents === 0 ? 'Balanced' : 'Closed',
                        tone: s.varianceCents === 0 ? 'success' : 'neutral',
                      }),
            },
          ],
        }).el,
        () => exportRegisterReconciliation(/** @type {any} */ (params)),
      ),
      h(
        'p',
        { class: 'text-muted report-note' },
        `Shifts are listed by the day they were opened, in the business's time zone (${report.period.timezone}). Expected cash is the opening float plus cash sales, less cash refunds, plus cash in, less cash out and payouts. Card payments are not in the drawer.`,
      ),
    );
  },
  exportAll: (params) => exportRegisterReconciliation(/** @type {any} */ (params)),
});
