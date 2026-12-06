import { exportStockReport, getStockReport } from '../../core/api/resources.js';
import { h } from '../../core/dom/h.js';
import { formatDate } from '../../core/format/date.js';
import { formatMoney } from '../../core/format/money.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createTable } from '../../components/table/table.js';
import { createReportPage } from './report-shell.js';

/** @param {number | null} cents */
const money = (cents) => (cents === null ? '-' : formatMoney(cents));

/**
 * Stock valuation: what is on the shelves now, at cost and at the selling price. A snapshot of
 * now, worked out by the server. Cost needs permission to see costs.
 */
export default createReportPage({
  title: 'Stock value',
  description: 'What the stock on your shelves is worth right now.',
  active: 'stock',
  period: false,
  fetch: (params) => getStockReport(params),
  draw(report, { panel, tile }, params) {
    const t = report.totals;
    const costs = report.canSeeCosts;
    const valueColumns = costs
      ? [
          {
            key: 'cost',
            header: 'At cost',
            align: /** @type {const} */ ('end'),
            render: (/** @type {import('../../core/api/resources.js').StockValue} */ r) =>
              money(r.costValueCents),
          },
        ]
      : [];
    const retailColumn = {
      key: 'retail',
      header: 'At selling price',
      align: /** @type {const} */ ('end'),
      render: (/** @type {import('../../core/api/resources.js').StockValue} */ r) =>
        formatMoney(r.retailValueCents),
    };
    const unitsColumn = {
      key: 'units',
      header: 'Units',
      align: /** @type {const} */ ('end'),
      render: (/** @type {import('../../core/api/resources.js').StockValue} */ r) =>
        formatQuantity(r.units),
    };
    const exporter = (/** @type {'branches' | 'categories' | 'products' | 'summary'} */ s) => () =>
      exportStockReport(s, params);

    return h(
      'div',
      { class: 'report-body' },
      h(
        'dl',
        { class: 'report-tiles' },
        costs
          ? tile('Stock at cost', money(t.costValueCents), 'Current cost prices, excl. VAT')
          : null,
        tile(
          'Stock at selling price',
          formatMoney(t.retailValueCents),
          'Selling prices, VAT included',
        ),
        tile('Units in stock', formatQuantity(t.units), `${t.linesInStock} products`),
        tile(
          'Oversold',
          String(t.negativeLines),
          t.negativeLines > 0 ? `${formatQuantity(t.negativeUnits)} units below zero` : 'None',
        ),
      ),
      t.negativeLines > 0
        ? createAlert({
            tone: 'warning',
            title: 'Some products are oversold',
            message: `${t.negativeLines} ${t.negativeLines === 1 ? 'product has' : 'products have'} negative stock. It is not valued, so real stock is not hidden. Count and correct it on the Stock page.`,
          })
        : null,
      costs && (t.noCostLines ?? 0) > 0
        ? createAlert({
            tone: 'warning',
            title: 'Some stock has no cost price',
            message: `${t.noCostLines} ${t.noCostLines === 1 ? 'product in stock has' : 'products in stock have'} no cost price, so ${t.noCostLines === 1 ? 'it is' : 'they are'} valued at nothing and stock at cost is understated.`,
          })
        : null,
      panel(
        'st-branches',
        'By branch',
        createTable({
          caption: 'Stock value by branch',
          rowKey: (b) => b.branchId,
          rows: report.byBranch,
          columns: [
            { key: 'name', header: 'Branch', render: (b) => b.name },
            unitsColumn,
            ...valueColumns,
            retailColumn,
          ],
        }).el,
        exporter('branches'),
      ),
      panel(
        'st-categories',
        'By category',
        createTable({
          caption: 'Stock value by category',
          rowKey: (c) => c.categoryId ?? 'none',
          rows: report.byCategory,
          empty: { title: 'No stock on hand', icon: 'package' },
          columns: [
            { key: 'name', header: 'Category', render: (c) => c.name },
            unitsColumn,
            ...valueColumns,
            retailColumn,
          ],
        }).el,
        exporter('categories'),
      ),
      panel(
        'st-products',
        'Most valuable products',
        createTable({
          caption: 'Products holding the most value',
          rowKey: (l) => l.variantId,
          rows: report.topLines,
          empty: { title: 'No stock on hand', icon: 'package' },
          columns: [
            {
              key: 'name',
              header: 'Product',
              render: (l) =>
                h(
                  'div',
                  { class: 'person' },
                  h('span', { class: 'person__name' }, l.description),
                  h('span', { class: 'person__email' }, `${l.sku} - ${l.category}`),
                ),
            },
            unitsColumn,
            ...valueColumns,
            retailColumn,
          ],
        }).el,
        exporter('products'),
      ),
      h(
        'p',
        { class: 'text-muted report-note' },
        `As of ${formatDate(report.asOf, { withTime: true })}. This is a snapshot of stock now, not of a past date. Only stock-tracked products are counted. Cost uses each product's current cost price.`,
      ),
    );
  },
  exportAll: (params) => exportStockReport('summary', params),
});
