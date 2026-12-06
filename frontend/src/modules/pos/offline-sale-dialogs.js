import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { parseMoney } from '../../core/format/money-input.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { formatBps } from '../../core/format/percent.js';
import { cashDue } from '../../core/offline/offline-sale.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import { preferredPaperWidth, printSlip } from '../sales/receipt.js';
import '../sales/receipt.css';
import './pos.css';

/** @typedef {import('../../core/offline/offline-queue.js').QueueRecord} QueueRecord */

/** @param {string} term @param {string} value @param {string} [className] */
function row(term, value, className) {
  return h(
    'div',
    { class: ['pay-summary__row', className] },
    h('dt', null, term),
    h('dd', { class: 'tabular-nums' }, value),
  );
}

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Take CASH for a sale while the till is offline. Card payments are never taken offline,
 * because a card machine cannot confirm them without a connection. The sale is kept on this
 * device and sent to the server when the connection returns; the server prices it again from
 * the same catalogue and gives it its invoice number.
 *
 * @param {{
 *   cart: ReturnType<typeof import('./cart-store.js').createCartStore>,
 *   branch: { id: string, name: string },
 *   offline: import('../../core/offline/offline-service.js').OfflineService,
 *   onSold: (record: QueueRecord) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openOfflinePayDialog({ cart, branch, offline, onSold }) {
  const formId = uniqueId('offline-pay-form');
  const total = cart.priced().totalCents;
  const { roundingCents, dueCents } = cashDue(total);

  const cashHanded = createMoneyField({ label: 'Cash handed over' });
  const summary = h('dl', { class: 'pay-summary', 'aria-live': 'polite' });
  const alertSlot = h('div');
  const complete = /** @type {HTMLButtonElement} */ (
    createButton({
      label: 'Keep sale on this device',
      variant: 'primary',
      type: 'submit',
      size: 'lg',
    })
  );

  function compute() {
    const raw = cashHanded.getValue().trim();
    if (raw === '') return { ok: dueCents === 0, tendered: 0 };
    const parsed = parseMoney(raw);
    if (!parsed.ok) return { ok: false, message: `Cash: ${parsed.message}`, tendered: 0 };
    const tendered = parsed.cents ?? 0;
    if (tendered < dueCents) {
      return { ok: false, message: `Short by ${formatMoney(dueCents - tendered)}.`, tendered };
    }
    return { ok: true, tendered };
  }

  function sync() {
    const state = compute();
    const rows = [row('Total', formatMoney(total))];
    if (roundingCents !== 0) rows.push(row('Cash rounding', formatMoney(roundingCents)));
    rows.push(row('Amount due', formatMoney(dueCents), 'pay-summary__row--due'));
    if (state.ok && state.tendered > dueCents) {
      rows.push(
        row('Change to give', formatMoney(state.tendered - dueCents), 'pay-summary__row--change'),
      );
    } else if (!state.ok && state.message) {
      rows.push(h('p', { class: 'pay-summary__problem' }, state.message));
    }
    summary.replaceChildren(...rows);
    complete.disabled = !state.ok;
  }
  cashHanded.input.addEventListener('input', sync);

  const quick = h(
    'div',
    { class: 'pay-quick', role: 'group', 'aria-label': 'Quick cash amounts' },
    createButton({
      label: `Exact ${formatMoney(dueCents)}`,
      size: 'sm',
      onClick: () => {
        cashHanded.input.value = (dueCents / 100).toFixed(2);
        sync();
      },
    }),
    ...[5000, 10000, 20000, 50000]
      .filter((note) => note > dueCents)
      .slice(0, 3)
      .map((note) =>
        createButton({
          label: formatMoney(note),
          size: 'sm',
          onClick: () => {
            cashHanded.input.value = (note / 100).toFixed(2);
            sync();
          },
        }),
      ),
  );

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();
        const state = compute();
        if (!state.ok) return;
        setButtonLoading(complete, true);
        try {
          const record = await offline.sellOffline({
            items: cart.lines.map((line) => ({
              variantId: line.variantId,
              name: line.name,
              sku: line.sku,
              unit: line.unit,
              unitPriceCents: line.unitPriceCents,
              rateBps: line.rateBps,
              quantity: line.quantity,
            })),
            tenderedCents: state.tendered,
            branch,
          });
          modal.close('sold');
          onSold(record);
        } catch (error) {
          setButtonLoading(complete, false);
          alertSlot.append(
            createAlert({
              tone: 'danger',
              message: `The sale could not be saved on this device. ${describeApiError(error)}`,
            }),
          );
        }
      },
    },
    alertSlot,
    createAlert({
      tone: 'warning',
      title: 'Offline: cash only',
      message:
        'There is no connection, so this sale is kept on this device and sent when the connection returns. Card payments cannot be taken offline.',
    }),
    h(
      'div',
      { class: 'pay-total' },
      h('span', { class: 'text-muted' }, `Total at ${branch.name}`),
      h('strong', { class: 'tabular-nums' }, formatMoney(total)),
    ),
    quick,
    cashHanded.el,
    summary,
  );

  const modal = createModal({
    title: 'Take cash (offline)',
    description: 'The sale is saved on this device first.',
    size: 'lg',
    content: form,
    footer: [
      createButton({ label: 'Back to the sale', onClick: () => modal.close('cancel') }),
      complete,
    ],
    initialFocus: cashHanded.input,
  });
  complete.setAttribute('form', formId);
  sync();
  return modal.open();
}

/**
 * The provisional receipt: what the customer gets while the till is offline. It is plainly
 * NOT a tax invoice and has no invoice number: the server assigns that when the sale arrives.
 *
 * @param {QueueRecord} record
 * @param {{ width?: import('../sales/receipt-format.js').PaperWidth }} [options]
 */
export function createProvisionalReceipt(record, { width = '80mm' } = {}) {
  const p = record.preview;
  const line = (/** @type {string} */ label, /** @type {string} */ value, strong = false) =>
    h(
      'div',
      { class: ['receipt__row', strong && 'receipt__row--strong'] },
      h('span', null, label),
      h('span', { class: 'tabular-nums' }, value),
    );
  return h(
    'article',
    {
      class: ['receipt', `receipt--${width}`],
      'aria-label': `Provisional receipt ${record.localRef}`,
    },
    h(
      'header',
      { class: 'receipt__head' },
      h('h2', { class: 'receipt__business' }, p.business),
      p.branch ? h('p', null, p.branch) : null,
    ),
    h('p', { class: 'receipt__title' }, 'Provisional receipt'),
    h(
      'p',
      { class: 'receipt__note' },
      'Not a tax invoice. Your invoice number is given when this sale reaches our system.',
    ),
    h(
      'div',
      { class: 'receipt__meta' },
      line('Reference', record.localRef),
      line('Date', when.format(new Date(record.soldAt))),
    ),
    h(
      'ul',
      { class: 'receipt__lines' },
      p.lines.map((item) =>
        h(
          'li',
          { class: 'receipt__line' },
          h(
            'div',
            { class: 'receipt__row' },
            h('span', { class: 'receipt__desc' }, item.description),
            h('span', { class: 'tabular-nums' }, formatMoney(item.totalCents)),
          ),
          h(
            'div',
            { class: 'receipt__sub' },
            `${formatQuantity(item.quantity)} x ${formatMoney(item.unitPriceCents)}`,
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'receipt__totals' },
      line('Total', formatMoney(p.totalCents)),
      p.roundingCents !== 0 ? line('Cash rounding', formatMoney(p.roundingCents)) : null,
      line('Amount due', formatMoney(p.dueCents), true),
      line('VAT included', formatMoney(p.vatCents)),
    ),
    h(
      'div',
      { class: 'receipt__payments' },
      line('Cash', formatMoney(p.dueCents)),
      h('div', { class: 'receipt__sub' }, `Tendered ${formatMoney(p.tenderedCents)}`),
      p.changeCents > 0 ? line('Change', formatMoney(p.changeCents), true) : null,
    ),
    h(
      'p',
      { class: 'receipt__sub' },
      `VAT shown at ${[...new Set(p.lines.map((l) => formatBps(l.rateBps)))].join(', ')}. Amounts are confirmed when the sale is recorded.`,
    ),
    h('p', { class: 'receipt__thanks' }, 'Thank you'),
  );
}

/**
 * Shown after an offline sale is stored on the device: the change to hand back, a
 * provisional receipt, and a plain reminder that the sale is not yet on the server.
 *
 * @param {{ record: QueueRecord, onNewSale: () => void }} options
 * @returns {Promise<string>}
 */
export function openOfflineSaleCompleteDialog({ record, onNewSale }) {
  const p = record.preview;
  const print = createButton({
    label: 'Print provisional receipt',
    icon: 'printer',
    size: 'lg',
    onClick: () =>
      void printSlip((width) => createProvisionalReceipt(record, { width }), preferredPaperWidth()),
  });
  const newSale = createButton({
    label: 'New sale',
    variant: 'primary',
    size: 'lg',
    onClick: () => modal.close('new'),
  });
  const modal = createModal({
    title: 'Sale kept on this device',
    description: `Reference ${record.localRef}`,
    content: h(
      'div',
      { class: 'dialog-form sale-complete' },
      p.changeCents > 0
        ? h(
            'div',
            { class: 'sale-complete__change', role: 'status' },
            h('span', null, 'Give change'),
            h('strong', { class: 'tabular-nums' }, formatMoney(p.changeCents)),
          )
        : h('p', { class: 'sale-complete__paid', role: 'status' }, 'Paid in full. No change.'),
      h(
        'dl',
        { class: 'pay-summary' },
        row('Total', formatMoney(p.totalCents)),
        p.roundingCents !== 0 ? row('Cash rounding', formatMoney(p.roundingCents)) : null,
        row('Amount paid', formatMoney(p.dueCents), 'pay-summary__row--due'),
        row('VAT included', formatMoney(p.vatCents)),
      ),
      createAlert({
        tone: 'warning',
        title: 'Not on the server yet',
        message:
          'This sale is stored on this device and will be sent automatically when the connection returns. Keep this device and browser until it has been sent. The invoice number is given then.',
      }),
    ),
    footer: [print, newSale],
    dismissible: false,
    initialFocus: newSale,
    onClose: onNewSale,
  });
  return modal.open();
}
