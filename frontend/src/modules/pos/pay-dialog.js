import { h, uniqueId } from '../../core/dom/h.js';
import { createSale } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { parseMoney } from '../../core/format/money-input.js';
import { formatQuantity } from '../../core/format/quantity.js';
import { amountDue } from '../../core/pricing/cart.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { openSaleReceiptDialog } from '../sales/sale-receipt-dialog.js';
import './pos.css';

/** A fresh reference for one sale; sent again unchanged if the request is retried. */
const newSaleReference = () => `sale_${crypto.randomUUID().replaceAll('-', '')}`;

/**
 * Take payment for the basket: cash (with change), card (with the terminal's
 * approval reference) or a split between them.
 *
 * What is sent is WHAT is sold and HOW it is paid. The server works out the
 * prices, VAT and totals itself; the figures shown here are a preview of the
 * same rules. Pressing "Complete sale" twice, or retrying after the connection
 * drops, can never charge twice, because every attempt carries the same sale
 * reference.
 *
 * @param {{
 *   cart: ReturnType<typeof import('./cart-store.js').createCartStore>,
 *   branch: { id: string, name: string },
 *   note?: string,
 *   onSold: (result: import('../../core/api/resources.js').SaleResult) => void,
 * }} options  `note` is kept on the sale (an exchange says which credit note it replaces).
 * @returns {Promise<string>}
 */
export function openPayDialog({ cart, branch, note, onSold }) {
  const formId = uniqueId('pay-form');
  const reference = newSaleReference();
  const priced = cart.priced();
  const total = priced.totalCents;

  const cardAmount = createMoneyField({
    label: 'Card amount',
    optional: true,
    hint: 'Leave empty to pay entirely in cash.',
  });
  const cardReference = createInput({
    label: 'Card approval reference',
    hint: 'The approval or slip number shown by the card machine. Only enter it once the machine has approved the payment.',
    autocomplete: 'off',
  });
  const cashHanded = createMoneyField({ label: 'Cash handed over', optional: true });
  const summary = h('dl', { class: 'pay-summary', 'aria-live': 'polite' });
  const alertSlot = h('div');
  const complete = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Complete sale', variant: 'primary', type: 'submit', size: 'lg' })
  );

  /** Reads an optional amount without showing errors while the person is still typing. */
  const readCents = (/** @type {string} */ raw) => {
    const text = raw.trim();
    if (text === '') return { ok: true, cents: 0 };
    const parsed = parseMoney(text);
    return parsed.ok ? { ok: true, cents: parsed.cents } : { ok: false, message: parsed.message };
  };

  function compute() {
    const card = readCents(cardAmount.getValue());
    const cash = readCents(cashHanded.getValue());
    if (!card.ok) return { ok: false, message: `Card amount: ${card.message}` };
    if (!cash.ok) return { ok: false, message: `Cash: ${cash.message}` };

    const cardCents = card.cents ?? 0;
    const tendered = cash.cents ?? 0;
    // Cash is rounded to 5 cents only when no card is involved.
    const { roundingCents, dueCents } = amountDue(total, cardCents === 0);

    if (cardCents > dueCents) {
      return {
        ok: false,
        message: 'The card amount is more than the amount due.',
        dueCents,
        roundingCents,
      };
    }
    const cashDue = dueCents - cardCents;
    if (cardCents > 0 && cardReference.getValue().trim() === '') {
      return {
        ok: false,
        message: 'Enter the approval reference from the card machine.',
        dueCents,
        roundingCents,
        cardCents,
        cashDue,
        tendered,
      };
    }
    if (cashDue > 0 && tendered < cashDue) {
      return {
        ok: false,
        message: `Short by ${formatMoney(cashDue - tendered)}.`,
        dueCents,
        roundingCents,
        cardCents,
        cashDue,
        tendered,
      };
    }
    if (cashDue === 0 && cardCents > 0 && tendered > 0) {
      return {
        ok: false,
        message: 'The card covers the whole amount. Clear the cash.',
        dueCents,
        roundingCents,
        cardCents,
        cashDue,
        tendered,
      };
    }
    if (cashDue === 0 && cardCents === 0 && tendered > 0 && total > 0) {
      return {
        ok: false,
        message: 'Nothing is due after rounding, so no cash is needed.',
        dueCents,
        roundingCents,
        cardCents,
        cashDue,
        tendered,
      };
    }
    return {
      ok: true,
      dueCents,
      roundingCents,
      cardCents,
      cashDue,
      tendered,
      changeCents: cardCents === 0 || cashDue > 0 ? Math.max(0, tendered - cashDue) : 0,
    };
  }

  /** @param {string} term @param {string} value @param {string} [className] */
  const row = (term, value, className) =>
    h(
      'div',
      { class: ['pay-summary__row', className] },
      h('dt', null, term),
      h('dd', { class: 'tabular-nums' }, value),
    );

  function sync() {
    const state = compute();
    const due = state.dueCents ?? total;
    const rows = [row('Total', formatMoney(total))];
    if ((state.roundingCents ?? 0) !== 0) {
      rows.push(row('Cash rounding', formatMoney(state.roundingCents ?? 0)));
    }
    rows.push(row('Amount due', formatMoney(due), 'pay-summary__row--due'));
    if ((state.cardCents ?? 0) > 0) rows.push(row('On card', formatMoney(state.cardCents ?? 0)));
    if (state.ok) {
      if ((state.changeCents ?? 0) > 0) {
        rows.push(
          row('Change to give', formatMoney(state.changeCents ?? 0), 'pay-summary__row--change'),
        );
      }
    } else if (state.message) {
      rows.push(h('p', { class: 'pay-summary__problem' }, state.message));
    }
    summary.replaceChildren(...rows);
    complete.disabled = !state.ok;
  }

  for (const el of [cardAmount.input, cardReference.input, cashHanded.input]) {
    el.addEventListener('input', sync);
  }

  /** Quick amounts: exactly what is due, and the next notes up from it. */
  const quickCash = h('div', {
    class: 'pay-quick',
    role: 'group',
    'aria-label': 'Quick cash amounts',
  });
  const renderQuick = () => {
    const { dueCents } = amountDue(total, true);
    const notes = [5000, 10000, 20000, 50000].filter((note) => note > dueCents).slice(0, 3);
    quickCash.replaceChildren(
      createButton({
        label: `Exact ${formatMoney(dueCents)}`,
        size: 'sm',
        onClick: () => {
          cardAmount.input.value = '';
          cashHanded.input.value = (dueCents / 100).toFixed(2);
          sync();
        },
      }),
      ...notes.map((note) =>
        createButton({
          label: formatMoney(note),
          size: 'sm',
          onClick: () => {
            cardAmount.input.value = '';
            cashHanded.input.value = (note / 100).toFixed(2);
            sync();
          },
        }),
      ),
      createButton({
        label: 'Whole amount on card',
        size: 'sm',
        onClick: () => {
          cardAmount.input.value = (total / 100).toFixed(2);
          cashHanded.input.value = '';
          sync();
          cardReference.focus();
        },
      }),
    );
  };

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

        /** @type {Array<{ method: 'cash', tenderedCents: number } | { method: 'card', amountCents: number, reference: string }>} */
        const payments = [];
        if ((state.cardCents ?? 0) > 0) {
          payments.push({
            method: 'card',
            amountCents: state.cardCents ?? 0,
            reference: cardReference.getValue().trim(),
          });
        }
        if ((state.cashDue ?? 0) > 0 || ((state.cardCents ?? 0) === 0 && total > 0)) {
          payments.push({ method: 'cash', tenderedCents: state.tendered ?? 0 });
        }

        setButtonLoading(complete, true);
        try {
          const result = await createSale({
            branchId: branch.id,
            idempotencyKey: reference,
            ...cart.toRequest(),
            payments,
            ...(note ? { note } : {}),
            ...(cart.customer ? { customerId: cart.customer.id } : {}),
            ...(cart.reward ? { rewardId: cart.reward.id } : {}),
          });
          modal.close('sold');
          onSold(result);
        } catch (error) {
          setButtonLoading(complete, false);
          const offline = !(error instanceof Error && 'status' in error);
          alertSlot.append(
            createAlert({
              tone: 'danger',
              message: offline
                ? 'We could not confirm the sale because the connection dropped. Press "Complete sale" again: it is safe, and the customer will not be charged twice.'
                : describeApiError(error),
            }),
          );
        }
      },
    },
    alertSlot,
    note ? h('p', { class: 'text-muted' }, note) : null,
    h(
      'div',
      { class: 'pay-total' },
      h('span', { class: 'text-muted' }, `Total at ${branch.name}`),
      h('strong', { class: 'tabular-nums' }, formatMoney(total)),
    ),
    quickCash,
    h('div', { class: 'form-grid' }, cashHanded.el, cardAmount.el),
    cardReference.el,
    summary,
  );

  const modal = createModal({
    title: 'Take payment',
    description: 'Cash, card or a mix of both.',
    size: 'lg',
    content: form,
    footer: [
      createButton({ label: 'Back to the sale', onClick: () => modal.close('cancel') }),
      complete,
    ],
    initialFocus: cashHanded.input,
  });
  complete.setAttribute('form', formId);
  renderQuick();
  sync();

  return modal.open();
}

/**
 * Shown after a sale is recorded: the invoice number, the change to hand back
 * and, if any item was sold beyond its counted stock, which ones to recount.
 *
 * @param {{
 *   result: import('../../core/api/resources.js').SaleResult,
 *   onNewSale: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openSaleCompleteDialog({ result, onNewSale }) {
  const receipt = createButton({
    label: 'Receipt',
    icon: 'receipt',
    size: 'lg',
    onClick: async () => {
      await openSaleReceiptDialog({ saleId: result.saleId, invoiceNumber: result.invoiceNumber });
      newSale.focus();
    },
  });
  const newSale = createButton({
    label: 'New sale',
    variant: 'primary',
    size: 'lg',
    onClick: () => modal.close('new'),
  });

  const modal = createModal({
    title: result.replayed ? 'Sale already recorded' : 'Sale complete',
    description: `Invoice ${result.invoiceNumber}`,
    content: h(
      'div',
      { class: 'dialog-form sale-complete' },
      result.changeCents > 0
        ? h(
            'div',
            { class: 'sale-complete__change', role: 'status' },
            h('span', null, 'Give change'),
            h('strong', { class: 'tabular-nums' }, formatMoney(result.changeCents)),
          )
        : h('p', { class: 'sale-complete__paid', role: 'status' }, 'Paid in full. No change.'),
      h(
        'dl',
        { class: 'pay-summary' },
        row('Total', formatMoney(result.totalCents)),
        result.roundingCents !== 0 ? row('Cash rounding', formatMoney(result.roundingCents)) : null,
        row('Amount paid', formatMoney(result.amountDueCents), 'pay-summary__row--due'),
        row('VAT included', formatMoney(result.vatCents)),
      ),
      result.loyalty
        ? h(
            'dl',
            { class: 'pay-summary' },
            result.loyalty.redeemed > 0
              ? row('Points spent on reward', String(result.loyalty.redeemed))
              : null,
            row('Points earned', String(result.loyalty.earned)),
            row('Points balance', String(result.loyalty.balance)),
          )
        : null,
      result.replayed
        ? createAlert({
            tone: 'info',
            message: 'This sale had already been recorded. Nothing was charged a second time.',
          })
        : null,
      result.negativeStock.length > 0
        ? createAlert({
            tone: 'warning',
            title: 'Stock needs a recount',
            message: result.negativeStock
              .map((item) => `${item.description}: now ${formatQuantity(item.quantityAfter)}`)
              .join('; '),
          })
        : null,
    ),
    footer: [receipt, newSale],
    dismissible: false,
    initialFocus: newSale,
    onClose: onNewSale,
  });
  return modal.open();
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
