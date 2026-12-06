import { h } from '../../core/dom/h.js';
import { localPreferences } from '../../core/storage/local-preferences.js';
import { createButton } from '../../components/button/button.js';
import { createSelect } from '../../components/form/select.js';
import { buildCreditNote, buildReceipt } from './receipt-format.js';
import './receipt.css';

const WIDTH_KEY = 'receipt-width';

/** @returns {import('./receipt-format.js').PaperWidth} */
export function preferredPaperWidth() {
  return localPreferences.get(WIDTH_KEY) === '58mm' ? '58mm' : '80mm';
}

/**
 * The receipt for a completed sale, as a thermal-roll style slip. The same
 * element is shown on screen and printed, so what the cashier sees is what the
 * customer gets.
 *
 * @param {import('../../core/api/resources.js').SaleDetail} sale
 * @param {{ width?: import('./receipt-format.js').PaperWidth }} [options]
 */
export function createReceipt(sale, { width = '80mm' } = {}) {
  const r = buildReceipt(sale);
  const row = (/** @type {string} */ label, /** @type {string} */ value, strong = false) =>
    h(
      'div',
      { class: ['receipt__row', strong && 'receipt__row--strong'] },
      h('span', null, label),
      h('span', { class: 'tabular-nums' }, value),
    );

  return h(
    'article',
    { class: ['receipt', `receipt--${width}`], 'aria-label': `${r.title} ${r.invoiceNumber}` },
    h(
      'header',
      { class: 'receipt__head' },
      h('h2', { class: 'receipt__business' }, r.business),
      r.vatNumber ? h('p', null, `VAT no. ${r.vatNumber}`) : null,
      r.branch ? h('p', null, r.branch) : null,
      r.address ? h('p', null, r.address) : null,
      r.phone ? h('p', null, r.phone) : null,
    ),
    h('p', { class: 'receipt__title' }, r.title),
    r.note ? h('p', { class: 'receipt__note' }, r.note) : null,
    h(
      'div',
      { class: 'receipt__meta' },
      row('Invoice', r.invoiceNumber),
      row('Date', r.when),
      r.cashier ? row('Served by', r.cashier) : null,
      r.customer ? row('Customer', r.customer) : null,
    ),
    h(
      'ul',
      { class: 'receipt__lines' },
      r.lines.map((line) =>
        h(
          'li',
          { class: 'receipt__line' },
          h(
            'div',
            { class: 'receipt__row' },
            h('span', { class: 'receipt__desc' }, line.description),
            h('span', { class: 'tabular-nums' }, line.total),
          ),
          line.detail ? h('div', { class: 'receipt__sub' }, line.detail) : null,
          line.discount ? row('Discount', line.discount) : null,
        ),
      ),
    ),
    h(
      'div',
      { class: 'receipt__totals' },
      r.totals.map((total) => row(total.label, total.value, total.strong)),
      r.discountReason ? h('p', { class: 'receipt__sub' }, `Discount: ${r.discountReason}`) : null,
    ),
    h(
      'table',
      { class: 'receipt__vat' },
      h('caption', null, r.vat.length > 0 ? `VAT included (${r.vatTotal})` : 'No VAT on this sale'),
      r.vat.length > 0
        ? h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { scope: 'col' }, 'Rate'),
              h('th', { scope: 'col' }, 'Excl.'),
              h('th', { scope: 'col' }, 'VAT'),
              h('th', { scope: 'col' }, 'Incl.'),
            ),
          )
        : null,
      h(
        'tbody',
        null,
        r.vat.map((group) =>
          h(
            'tr',
            null,
            h('td', null, group.rate),
            h('td', { class: 'tabular-nums' }, group.excluding),
            h('td', { class: 'tabular-nums' }, group.vat),
            h('td', { class: 'tabular-nums' }, group.including),
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'receipt__payments' },
      r.payments.map((payment) =>
        h(
          'div',
          null,
          row(payment.label, payment.amount),
          payment.tendered
            ? h('div', { class: 'receipt__sub' }, `Tendered ${payment.tendered}`)
            : null,
          payment.reference
            ? h('div', { class: 'receipt__sub' }, `Ref ${payment.reference}`)
            : null,
        ),
      ),
      r.change ? row('Change', r.change, true) : null,
    ),
    r.loyalty
      ? h(
          'div',
          { class: 'receipt__totals' },
          r.loyalty.redeemed > 0
            ? row(
                r.loyalty.rewardName ? `Reward: ${r.loyalty.rewardName}` : 'Reward',
                `-${r.loyalty.redeemed} points`,
              )
            : null,
          row('Points earned', String(r.loyalty.earned)),
          r.loyalty.balance !== null ? row('Points balance', String(r.loyalty.balance)) : null,
        )
      : null,
    h('p', { class: 'receipt__thanks' }, 'Thank you'),
  );
}

/**
 * Prints one slip (a receipt or a credit note) through the browser's own print
 * dialog (works with any printer the operating system knows, including 58mm and
 * 80mm thermal rolls). Only the slip is printed: the rest of the page is hidden by
 * `receipt.css` while the print root exists. Direct ESC/POS printing and a
 * cash-drawer kick belong to the hardware phase and a desktop bridge.
 *
 * @param {(width: import('./receipt-format.js').PaperWidth) => HTMLElement} render
 * @param {import('./receipt-format.js').PaperWidth} width
 * @returns {Promise<void>} Resolves when the print dialog has closed.
 */
export function printSlip(render, width) {
  const root = h('div', { class: 'receipt-print-root' }, render(width));
  // @page cannot be set from a class, so the paper size is written when printing.
  const pageStyle = h(
    'style',
    { id: 'receipt-page-style' },
    `@page { size: ${width} auto; margin: 0; }`,
  );
  document.head.append(pageStyle);
  document.body.append(root);
  document.documentElement.classList.add('is-printing-receipt');

  return new Promise((resolve) => {
    const cleanUp = () => {
      window.removeEventListener('afterprint', cleanUp);
      document.documentElement.classList.remove('is-printing-receipt');
      root.remove();
      pageStyle.remove();
      resolve();
    };
    window.addEventListener('afterprint', cleanUp);
    // Let the browser lay the slip out before the dialog opens.
    requestAnimationFrame(() => window.print());
  });
}

/**
 * Prints a sale's receipt.
 *
 * @param {import('../../core/api/resources.js').SaleDetail} sale
 * @param {import('./receipt-format.js').PaperWidth} width
 */
export const printReceipt = (sale, width) =>
  printSlip((paper) => createReceipt(sale, { width: paper }), width);

/**
 * A slip on screen with the paper size and a Print button.
 *
 * @param {(width: import('./receipt-format.js').PaperWidth) => HTMLElement} render
 * @param {string} printLabel
 */
function createSlipViewer(render, printLabel) {
  let width = preferredPaperWidth();
  const holder = h('div', { class: 'receipt-viewer__paper' });
  const draw = () => holder.replaceChildren(render(width));

  const size = createSelect({
    label: 'Paper',
    hideLabel: true,
    options: [
      { value: '80mm', label: '80 mm roll' },
      { value: '58mm', label: '58 mm roll' },
    ],
    value: width,
    onChange: (value) => {
      width = value === '58mm' ? '58mm' : '80mm';
      localPreferences.set(WIDTH_KEY, width);
      draw();
    },
  });
  const print = createButton({
    label: printLabel,
    icon: 'printer',
    variant: 'primary',
    onClick: () => void printSlip(render, width),
  });
  draw();

  return {
    el: h(
      'div',
      { class: 'receipt-viewer' },
      h('div', { class: 'receipt-viewer__tools' }, size.el, print),
      holder,
    ),
    printButton: print,
  };
}

/**
 * The receipt on screen with the paper size and a Print button. Used in the
 * sales history.
 *
 * @param {import('../../core/api/resources.js').SaleDetail} sale
 */
export const createReceiptViewer = (sale) =>
  createSlipViewer((width) => createReceipt(sale, { width }), 'Print receipt');

/**
 * A credit note (the slip for a refund), shown the same way.
 *
 * @param {import('../../core/api/resources.js').RefundDetail} note
 */
export const createCreditNoteViewer = (note) =>
  createSlipViewer((width) => createCreditNote(note, { width }), 'Print credit note');

/**
 * The slip for a refund: a credit note that refers back to the tax invoice it
 * adjusts. Amounts are negative because they reduce what the customer paid.
 *
 * @param {import('../../core/api/resources.js').RefundDetail} note
 * @param {{ width?: import('./receipt-format.js').PaperWidth }} [options]
 */
export function createCreditNote(note, { width = '80mm' } = {}) {
  const r = buildCreditNote(note);
  const row = (/** @type {string} */ label, /** @type {string} */ value, strong = false) =>
    h(
      'div',
      { class: ['receipt__row', strong && 'receipt__row--strong'] },
      h('span', null, label),
      h('span', { class: 'tabular-nums' }, value),
    );

  return h(
    'article',
    { class: ['receipt', `receipt--${width}`], 'aria-label': `${r.title} ${r.creditNumber}` },
    h(
      'header',
      { class: 'receipt__head' },
      h('h2', { class: 'receipt__business' }, r.business),
      r.vatNumber ? h('p', null, `VAT no. ${r.vatNumber}`) : null,
      r.branch ? h('p', null, r.branch) : null,
      r.address ? h('p', null, r.address) : null,
      r.phone ? h('p', null, r.phone) : null,
    ),
    h('p', { class: 'receipt__title' }, r.title),
    h(
      'div',
      { class: 'receipt__meta' },
      row('Credit note', r.creditNumber),
      row('For invoice', r.invoiceNumber),
      row('Date', r.when),
      r.processedBy ? row('Done by', r.processedBy) : null,
      row('Reason', r.reason),
      r.isExchange ? row('Type', 'Exchange') : null,
    ),
    h(
      'ul',
      { class: 'receipt__lines' },
      r.lines.map((line) =>
        h(
          'li',
          { class: 'receipt__line' },
          h(
            'div',
            { class: 'receipt__row' },
            h('span', { class: 'receipt__desc' }, line.description),
            h('span', { class: 'tabular-nums' }, line.total),
          ),
          h('div', { class: 'receipt__sub' }, line.detail),
          line.returnedToStock
            ? null
            : h('div', { class: 'receipt__sub' }, 'Not returned to stock'),
        ),
      ),
    ),
    h(
      'div',
      { class: 'receipt__totals' },
      row('Total credited', r.total, true),
      r.rounding ? row('Cash rounding', r.rounding) : null,
      row('Paid back', r.paidOut, true),
      r.note ? h('p', { class: 'receipt__sub' }, r.note) : null,
    ),
    h(
      'table',
      { class: 'receipt__vat' },
      h('caption', null, `VAT credited (${r.vatTotal})`),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { scope: 'col' }, 'Rate'),
          h('th', { scope: 'col' }, 'Excl.'),
          h('th', { scope: 'col' }, 'VAT'),
          h('th', { scope: 'col' }, 'Incl.'),
        ),
      ),
      h(
        'tbody',
        null,
        r.vat.map((group) =>
          h(
            'tr',
            null,
            h('td', null, group.rate),
            h('td', { class: 'tabular-nums' }, group.excluding),
            h('td', { class: 'tabular-nums' }, group.vat),
            h('td', { class: 'tabular-nums' }, group.including),
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'receipt__payments' },
      r.payments.map((payment) =>
        h(
          'div',
          null,
          row(`${payment.label} back`, payment.amount),
          payment.reference
            ? h('div', { class: 'receipt__sub' }, `Ref ${payment.reference}`)
            : null,
        ),
      ),
    ),
    h('p', { class: 'receipt__thanks' }, 'Thank you'),
  );
}
