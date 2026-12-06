import { h, replaceChildren } from '../../core/dom/h.js';
import { exportSalesReport, getBusiness, getSalesReport } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { createButton } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';
import { createReportNav } from './report-nav.js';
import { bucketLabel, formatMargin, PRESETS, presetRange, todayIn } from './report-range.js';
import './reports.css';

/**
 * Sales reports: sales, refunds, VAT, cost and profit, and where the money came from. Every
 * figure is worked out by the server from the sales, refunds and the cost recorded when each
 * item was sold; this page only shows them. People without permission to see costs get the
 * same report without cost and profit.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    let destroyed = false;
    let requestId = 0;
    let timeZone = 'Africa/Johannesburg';

    const state = {
      preset: 'this-month',
      from: '',
      to: '',
      branchId: '',
      group: /** @type {'day' | 'week' | 'month'} */ ('day'),
    };

    const body = h('div', { class: 'report-body' });
    const alertSlot = h('div', { 'aria-live': 'polite' });

    const customDates = h('div', { class: 'report-dates' });
    const fromInput = createInput({ label: 'From', type: /** @type {any} */ ('date') });
    const toInput = createInput({ label: 'To', type: /** @type {any} */ ('date') });
    customDates.append(fromInput.el, toInput.el);

    const syncDates = () => {
      customDates.hidden = state.preset !== 'custom';
      if (state.preset !== 'custom') {
        const range = presetRange(state.preset, todayIn(timeZone));
        state.from = range.from;
        state.to = range.to;
      }
      fromInput.setValue(state.from);
      toInput.setValue(state.to);
    };
    const readCustom = () => {
      state.from = fromInput.getValue();
      state.to = toInput.getValue();
      void load();
    };
    fromInput.input.addEventListener('change', readCustom);
    toInput.input.addEventListener('change', readCustom);

    const preset = createSelect({
      label: 'Period',
      options: PRESETS.map((p) => ({ value: p.value, label: p.label })),
      value: state.preset,
      onChange: (value) => {
        state.preset = value;
        syncDates();
        if (value !== 'custom') void load();
      },
    });
    const branches = workspace.getState().branches;
    const branch = createSelect({
      label: 'Branch',
      options: [
        { value: '', label: branches.length > 1 ? 'All my branches' : 'All branches' },
        ...branches.map((b) => ({ value: b.id, label: b.name })),
      ],
      value: '',
      onChange: (value) => {
        state.branchId = value;
        void load();
      },
    });
    const group = createSelect({
      label: 'Group by',
      options: [
        { value: 'day', label: 'Day' },
        { value: 'week', label: 'Week' },
        { value: 'month', label: 'Month' },
      ],
      value: state.group,
      onChange: (value) => {
        state.group = /** @type {typeof state.group} */ (value);
        void load();
      },
    });

    /** @param {import('../../core/api/resources.js').SalesReportParams} params */
    const paramsFor = (params = currentParams()) => params;
    const currentParams = () => ({
      from: state.from,
      to: state.to,
      group: state.group,
      ...(state.branchId ? { branchId: state.branchId } : {}),
    });

    /** @param {'summary' | 'series' | 'products' | 'categories' | 'employees' | 'branches' | 'payments'} section */
    async function download(section) {
      try {
        const { blob, filename } = await exportSalesReport(section, paramsFor());
        const url = URL.createObjectURL(blob);
        const link = h('a', { href: url, download: filename });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast.success('Export ready', { message: filename, duration: 3000 });
      } catch (error) {
        toast.error('Could not export', { message: describeApiError(error) });
      }
    }

    /**
     * @param {string} id
     * @param {string} title
     * @param {import('../../core/dom/h.js').Child} content
     * @param {Parameters<typeof download>[0] | null} section
     */
    const panel = (id, title, content, section) =>
      h(
        'section',
        { class: 'surface report-panel', 'aria-labelledby': id },
        h(
          'div',
          { class: 'report-panel__head' },
          h('h2', { id, class: 'report-panel__title' }, title),
          section
            ? createButton({
                label: `Export ${title} (CSV)`,
                size: 'sm',
                variant: 'ghost',
                icon: 'download',
                onClick: () => void download(section),
              })
            : null,
        ),
        content,
      );

    /**
     * @param {string} label
     * @param {string} value
     * @param {string} [hint]
     */
    const tile = (label, value, hint) =>
      h(
        'div',
        { class: 'report-tile' },
        h('dt', { class: 'report-tile__label' }, label),
        h('dd', { class: 'report-tile__value tabular-nums' }, value),
        hint ? h('dd', { class: 'report-tile__hint text-muted' }, hint) : null,
      );

    /** @param {import('../../core/api/resources.js').SalesReport} report */
    function chart(report) {
      const max = Math.max(1, ...report.series.map((p) => Math.abs(p.netSalesCents)));
      return h(
        'div',
        {
          class: 'report-chart',
          role: 'img',
          'aria-label': 'Bar chart of net sales. The same figures are in the table below.',
        },
        report.series.map((point) =>
          h(
            'div',
            {
              class: 'report-chart__col',
              title: `${bucketLabel(point.start, report.period.group)}: ${formatMoney(point.netSalesCents)}`,
            },
            h('div', {
              class: [
                'report-chart__bar',
                { 'report-chart__bar--negative': point.netSalesCents < 0 },
              ],
              style: `height: ${Math.round((Math.abs(point.netSalesCents) / max) * 100)}%`,
            }),
          ),
        ),
      );
    }

    /** @param {import('../../core/api/resources.js').SalesReport} report */
    function draw(report) {
      const t = report.totals;
      const costs = report.canSeeCosts;
      const money = (/** @type {number | null} */ cents) =>
        cents === null ? '-' : formatMoney(cents);
      const profitColumns = costs
        ? [
            {
              key: 'profit',
              header: 'Gross profit',
              align: /** @type {const} */ ('end'),
              render: (/** @type {{ grossProfitCents: number | null }} */ row) =>
                money(row.grossProfitCents),
            },
          ]
        : [];

      const seriesTable = createTable({
        caption: 'Net sales over time',
        rowKey: (/** @type {import('../../core/api/resources.js').ReportPoint} */ p) => p.start,
        rows: report.series,
        empty: { title: 'No sales in this period', icon: 'chart-column' },
        columns: [
          {
            key: 'when',
            header:
              report.period.group === 'day'
                ? 'Day'
                : report.period.group === 'week'
                  ? 'Week'
                  : 'Month',
            render: (p) => bucketLabel(p.start, report.period.group),
          },
          { key: 'count', header: 'Sales', align: 'end', render: (p) => String(p.salesCount) },
          {
            key: 'net',
            header: 'Net sales',
            align: 'end',
            render: (p) => formatMoney(p.netSalesCents),
          },
          {
            key: 'exvat',
            header: 'Excl. VAT',
            align: 'end',
            render: (p) => formatMoney(p.netExVatCents),
          },
          ...profitColumns,
        ],
      });

      const productColumns = [
        {
          key: 'name',
          header: 'Product',
          render: (/** @type {import('../../core/api/resources.js').ReportProduct} */ p) =>
            h(
              'div',
              { class: 'person' },
              h('span', { class: 'person__name' }, p.description),
              h('span', { class: 'person__email' }, `${p.sku} - ${p.category}`),
            ),
        },
        {
          key: 'units',
          header: 'Units',
          align: /** @type {const} */ ('end'),
          render: (/** @type {import('../../core/api/resources.js').ReportProduct} */ p) =>
            formatQuantity(p.units),
        },
        {
          key: 'net',
          header: 'Net sales',
          align: /** @type {const} */ ('end'),
          render: (/** @type {import('../../core/api/resources.js').ReportProduct} */ p) =>
            formatMoney(p.netSalesCents),
        },
        ...profitColumns,
      ];

      replaceChildren(
        body,
        h(
          'dl',
          { class: 'report-tiles' },
          tile('Net sales', formatMoney(t.netSalesCents), 'Sales minus refunds, VAT included'),
          tile('Net sales excl. VAT', formatMoney(t.netExVatCents)),
          tile('VAT', formatMoney(t.vatCents)),
          tile(
            'Sales',
            String(t.salesCount),
            t.averageSaleCents > 0 ? `Average ${formatMoney(t.averageSaleCents)}` : undefined,
          ),
          tile(
            'Refunds',
            formatMoney(t.refundsCents),
            `${t.refundCount} refund${t.refundCount === 1 ? '' : 's'}`,
          ),
          tile('Discounts given', formatMoney(t.discountsCents)),
          costs
            ? tile('Cost of goods', money(t.cogsCents), 'At the cost when sold, excl. VAT')
            : null,
          costs
            ? tile('Gross profit', money(t.grossProfitCents), `Margin ${formatMargin(t.marginBps)}`)
            : null,
        ),
        costs && (t.zeroCostLines ?? 0) > 0
          ? createAlert({
              tone: 'warning',
              title: 'Some items had no cost recorded',
              message: `${t.zeroCostLines} sold ${t.zeroCostLines === 1 ? 'line has' : 'lines have'} no cost price, so ${t.zeroCostLines === 1 ? 'it counts' : 'they count'} as costing nothing and profit is overstated. Set cost prices on those products.`,
            })
          : null,
        panel(
          'rp-series',
          `Net sales by ${report.period.group}`,
          h('div', null, chart(report), seriesTable.el),
          'series',
        ),
        h(
          'div',
          { class: 'report-grid' },
          panel(
            'rp-payments',
            'Payment methods',
            createTable({
              caption: 'Money by payment method',
              rowKey: (p) => p.method,
              rows: report.byPayment,
              columns: [
                {
                  key: 'method',
                  header: 'Method',
                  render: (p) => (p.method === 'cash' ? 'Cash' : 'Card'),
                },
                {
                  key: 'in',
                  header: 'Received',
                  align: 'end',
                  render: (p) => formatMoney(p.receivedCents),
                },
                {
                  key: 'out',
                  header: 'Refunded',
                  align: 'end',
                  render: (p) => formatMoney(p.refundedCents),
                },
                { key: 'net', header: 'Net', align: 'end', render: (p) => formatMoney(p.netCents) },
              ],
            }).el,
            'payments',
          ),
          panel(
            'rp-branches',
            'Branches',
            createTable({
              caption: 'Sales by branch',
              rowKey: (b) => b.branchId,
              rows: report.byBranch,
              empty: { title: 'No branches', icon: 'store' },
              columns: [
                { key: 'name', header: 'Branch', render: (b) => b.name },
                {
                  key: 'count',
                  header: 'Sales',
                  align: 'end',
                  render: (b) => String(b.salesCount),
                },
                {
                  key: 'net',
                  header: 'Net sales',
                  align: 'end',
                  render: (b) => formatMoney(b.netSalesCents),
                },
                ...profitColumns,
              ],
            }).el,
            'branches',
          ),
          panel(
            'rp-categories',
            'Categories',
            createTable({
              caption: 'Sales by category',
              rowKey: (c) => c.categoryId ?? 'none',
              rows: report.byCategory,
              empty: { title: 'No sales in this period', icon: 'chart-column' },
              columns: [
                { key: 'name', header: 'Category', render: (c) => c.name },
                {
                  key: 'units',
                  header: 'Units',
                  align: 'end',
                  render: (c) => formatQuantity(c.units),
                },
                {
                  key: 'net',
                  header: 'Net sales',
                  align: 'end',
                  render: (c) => formatMoney(c.netSalesCents),
                },
                ...profitColumns,
              ],
            }).el,
            'categories',
          ),
          panel(
            'rp-employees',
            'Employees',
            createTable({
              caption: 'Sales by employee',
              rowKey: (e) => e.userId,
              rows: report.byEmployee,
              empty: { title: 'No sales in this period', icon: 'chart-column' },
              columns: [
                { key: 'name', header: 'Employee', render: (e) => e.name || 'Unknown' },
                {
                  key: 'count',
                  header: 'Sales',
                  align: 'end',
                  render: (e) => String(e.salesCount),
                },
                {
                  key: 'net',
                  header: 'Net sales',
                  align: 'end',
                  render: (e) => formatMoney(e.netSalesCents),
                },
              ],
            }).el,
            'employees',
          ),
        ),
        panel(
          'rp-best',
          'Best sellers',
          createTable({
            caption: 'Best selling products',
            rowKey: (p) => p.variantId,
            rows: report.bestProducts,
            empty: { title: 'Nothing sold in this period', icon: 'package' },
            columns: productColumns,
          }).el,
          'products',
        ),
        panel(
          'rp-slow',
          'Slowest movers',
          createTable({
            caption: 'Slowest moving products',
            rowKey: (p) => p.variantId,
            rows: report.slowProducts,
            empty: { title: 'No products', icon: 'package' },
            columns: productColumns,
          }).el,
          null,
        ),
        h(
          'p',
          { class: 'text-muted report-note' },
          `Days are in the business's time zone (${report.period.timezone}). A refund counts on the day it was made. Cash rounding (${formatMoney(t.cashRoundingCents)} on sales) is kept apart from sales and VAT.`,
        ),
      );
    }

    async function load() {
      const id = ++requestId;
      alertSlot.replaceChildren();
      if (!state.from || !state.to) return;
      if (state.from > state.to) {
        alertSlot.append(
          createAlert({ tone: 'danger', message: 'The start date is after the end date.' }),
        );
        return;
      }
      replaceChildren(body, createLoadingRegion({ lines: 6, label: 'Loading report' }));
      try {
        const report = await getSalesReport(currentParams());
        if (destroyed || id !== requestId) return;
        draw(report);
      } catch (error) {
        if (destroyed || id !== requestId) return;
        replaceChildren(
          body,
          createErrorState({
            title: 'We could not load the report',
            description: describeApiError(error, 'Check your connection and try again.'),
            onRetry: () => void load(),
          }),
        );
      }
    }

    outlet.append(
      h(
        'div',
        { class: 'page report-page' },
        createPageHeader({
          title: 'Reports',
          description: 'Sales, refunds, VAT and profit, worked out from your records.',
          actions: createButton({
            label: 'Print or save as PDF',
            icon: 'printer',
            variant: 'secondary',
            onClick: () => window.print(),
          }),
        }),
        createReportNav('sales'),
        h('div', { class: 'report-filters' }, preset.el, customDates, branch.el, group.el),
        alertSlot,
        body,
      ),
    );

    // The business's own time zone decides what "today" is.
    getBusiness()
      .then((business) => {
        if (business.timezone) timeZone = business.timezone;
      })
      .catch(() => {})
      .finally(() => {
        if (destroyed) return;
        syncDates();
        void load();
      });

    return () => {
      destroyed = true;
    };
  },
};
