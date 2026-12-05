import { createRefund } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatQuantity, parseQuantity } from '../../core/format/quantity.js';
import { planPayout, previewRefund } from '../../core/pricing/refund.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createCheckbox, createRadioGroup } from '../../components/form/choice.js';
import { createInput } from '../../components/form/input.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import '../pos/pos.css'; // the payment summary and split styles are shared
import './sales.css';

/** A fresh reference for one refund; sent again unchanged if the request is retried. */
const newRefundReference = () => `refund_${crypto.randomUUID().replaceAll('-', '')}`;

/**
 * Refund some or all of a completed sale (a credit note), or take items back
 * for an exchange.
 *
 * What is sent is WHICH lines, HOW MANY, why, and how the money goes back; never
 * an amount. The server works out what each line was worth from what the
 * customer actually paid, puts returned stock back and numbers the credit note.
 * The figures shown here are a preview of the same rules. Pressing the button
 * twice, or retrying after the connection drops, can never pay out twice,
 * because every attempt carries the same reference.
 *
 * @param {{
 *   sale: import('../../core/api/resources.js').SaleDetail,
 *   branch: { id: string, name: string },
 *   onRefunded: (result: import('../../core/api/resources.js').RefundResult, kind: 'refund' | 'exchange') => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openRefundDialog({ sale, branch, onRefunded }) {
  const formId = uniqueId('refund-form');
  const reference = newRefundReference();

  const refundable = sale.items
    .map((item) => ({
      item,
      remaining: Math.round((item.quantity - item.refundedQuantity) * 1000) / 1000,
    }))
    .filter((line) => line.remaining > 0);

  /** @type {Map<number, { qty: HTMLInputElement, damaged: HTMLInputElement }>} */
  const controls = new Map();
  const summary = h('dl', { class: 'pay-summary', 'aria-live': 'polite' });
  const alertSlot = h('div');

  const reason = createInput({
    label: 'Reason',
    hint: 'For the record, for example "Faulty", "Wrong size" or "Changed their mind".',
    autocomplete: 'off',
    attrs: { maxlength: 200 },
  });
  const kind = createRadioGroup({
    legend: 'What is happening',
    options: [
      { value: 'refund', label: 'Refund', description: 'The customer gets their money back.' },
      {
        value: 'exchange',
        label: 'Exchange',
        description: 'The customer takes something else. You will ring up the new item next.',
      },
    ],
    value: 'refund',
  });
  const cardAmount = createMoneyField({
    label: 'Back to the card (optional)',
    optional: true,
    hint:
      sale.refundableCardCents > 0
        ? `Up to ${formatMoney(sale.refundableCardCents)} can go back to a card for this sale. Leave empty to refund in cash.`
        : 'This sale was not paid by card (or its card payments are already refunded), so it goes back in cash.',
    disabled: sale.refundableCardCents === 0,
  });
  const cardReference = createInput({
    label: 'Card refund reference',
    hint: 'The reference shown by the card machine for the refund. Only enter it once the machine has approved it.',
    autocomplete: 'off',
    disabled: sale.refundableCardCents === 0,
  });
  const submit = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Refund', variant: 'primary', type: 'submit', size: 'lg' })
  );

  /** What is chosen so far, or the first thing wrong with it. */
  function read() {
    /** @type {Array<{ lineNo: number, quantity: number, restock: boolean }>} */
    const chosen = [];
    const previewLines = refundable.map(({ item, remaining }) => {
      const control = /** @type {NonNullable<ReturnType<typeof controls.get>>} */ (
        controls.get(item.lineNo)
      );
      const text = control.qty.value.trim();
      let quantity = 0;
      let problem = null;
      if (text !== '') {
        const parsed = parseQuantity(text);
        if (!parsed.ok) problem = parsed.message;
        else if (parsed.quantity > remaining) {
          problem = `Only ${formatQuantity(remaining)} of ${item.description} can still be refunded.`;
        } else quantity = parsed.quantity;
      }
      if (quantity > 0) {
        chosen.push({ lineNo: item.lineNo, quantity, restock: !control.damaged.checked });
      }
      return { item, quantity, problem };
    });
    const firstProblem = previewLines.find((line) => line.problem)?.problem ?? null;
    const preview = previewRefund(
      previewLines.map(({ item, quantity, problem }) => ({
        totalCents: item.totalCents,
        vatCents: item.vatCents,
        vatRateBps: item.vatRateBps,
        quantity: item.quantity,
        refundedQuantity: item.refundedQuantity,
        refundQuantity: problem ? 0 : quantity,
      })),
    );
    return { chosen, preview, problem: firstProblem };
  }

  /** @returns {{ ok: true, cents: number } | { ok: false }} */
  const readCard = () => cardAmount.read();

  function sync() {
    const { chosen, preview } = read();
    const card = cardAmount.read();
    const cardCents = card.ok ? card.cents : 0;
    const plan = planPayout({ totalCents: preview.totalCents, cardCents });
    const rows = [
      row('Refund total', formatMoney(preview.totalCents)),
      preview.vatCents > 0 ? row('VAT included', formatMoney(preview.vatCents)) : null,
      plan.roundingCents !== 0 ? row('Cash rounding', formatMoney(plan.roundingCents)) : null,
      row('To pay back', formatMoney(plan.paidOutCents), 'pay-summary__row--due'),
      cardCents > 0 ? row('On the card', formatMoney(cardCents)) : null,
      plan.cashCents > 0 ? row('In cash', formatMoney(plan.cashCents)) : null,
    ];
    summary.replaceChildren(...rows.filter((r) => r !== null));
    submit
      .querySelector('.btn__label')
      ?.replaceChildren(
        chosen.length === 0 ? 'Refund' : `Refund ${formatMoney(plan.paidOutCents)}`,
      );
  }

  const lineList = h(
    'ul',
    { class: 'refund-lines', 'aria-label': 'Items that can be refunded' },
    refundable.map(({ item, remaining }) => {
      const qty = /** @type {HTMLInputElement} */ (
        h('input', {
          type: 'text',
          inputmode: 'decimal',
          class: 'refund-line__qty tabular-nums',
          autocomplete: 'off',
          placeholder: '0',
          'aria-label': `Quantity of ${item.description} to refund`,
        })
      );
      const damaged = createCheckbox({
        label: 'Damaged: do not put back in stock',
        onChange: () => sync(),
      });
      controls.set(item.lineNo, { qty, damaged: damaged.input });
      qty.addEventListener('input', sync);
      const all = createButton({
        label: `Refund all of ${item.description}`,
        size: 'sm',
        variant: 'ghost',
        onClick: () => {
          qty.value = String(remaining);
          sync();
        },
      });
      // Short on screen, but each button still says which item it is for.
      all.replaceChildren('All');
      all.setAttribute('aria-label', `Refund all of ${item.description}`);
      return h(
        'li',
        { class: 'refund-line' },
        h(
          'div',
          { class: 'refund-line__info' },
          h('strong', null, item.description),
          h(
            'span',
            { class: 'text-muted' },
            `Sold ${formatQuantity(item.quantity)} at ${formatMoney(item.unitPriceCents)}` +
              (item.refundedQuantity > 0
                ? `, ${formatQuantity(item.refundedQuantity)} already refunded`
                : ''),
          ),
        ),
        h('div', { class: 'refund-line__controls' }, qty, all),
        h('div', { class: 'refund-line__damaged' }, damaged.el),
      );
    }),
  );

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form refund-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();
        const { chosen, preview, problem } = read();
        const showError = (/** @type {string} */ message) =>
          alertSlot.replaceChildren(createAlert({ tone: 'danger', message }));
        if (problem) return showError(problem);
        if (chosen.length === 0) return showError('Choose at least one item to refund.');
        if (reason.getValue().trim() === '') {
          reason.setError('Give a reason for the refund.');
          reason.input.focus();
          return;
        }
        reason.setError(null);

        const card = readCard();
        if (!card.ok) return;
        const cardCents = card.cents;
        if (cardCents > sale.refundableCardCents) {
          return showError(
            `Only ${formatMoney(sale.refundableCardCents)} can still go back to a card for this sale.`,
          );
        }
        const plan = planPayout({ totalCents: preview.totalCents, cardCents });
        if (plan.error) return showError(plan.error);
        const cardRef = cardReference.getValue().trim();
        if (cardCents > 0 && cardRef === '') {
          cardReference.setError('Enter the reference shown on the card machine.');
          cardReference.input.focus();
          return;
        }
        cardReference.setError(null);

        /** @type {Parameters<typeof createRefund>[1]['payments']} */
        const payments = [];
        if (cardCents > 0)
          payments.push({ method: 'card', amountCents: cardCents, reference: cardRef });
        if (plan.cashCents > 0) payments.push({ method: 'cash' });

        const chosenKind = /** @type {'refund' | 'exchange'} */ (
          form.querySelector('input[type="radio"]:checked')?.getAttribute('value') ?? 'refund'
        );
        setButtonLoading(submit, true);
        try {
          const result = await createRefund(sale.id, {
            branchId: branch.id,
            idempotencyKey: reference,
            kind: chosenKind,
            reason: reason.getValue().trim(),
            items: chosen,
            payments,
          });
          modal.close('refunded');
          onRefunded(result, chosenKind);
        } catch (error) {
          setButtonLoading(submit, false);
          const offline = !(error instanceof Error && 'status' in error);
          showError(
            offline
              ? 'We could not confirm the refund because the connection dropped. Press the button again: it is safe, and nothing will be paid out twice.'
              : describeApiError(error),
          );
        }
      },
    },
    h(
      'p',
      { class: 'text-muted' },
      `Choose what comes back from invoice ${sale.invoiceNumber}. The amount is worked out from what the customer actually paid, including any discount.`,
    ),
    alertSlot,
    lineList,
    reason.el,
    kind.el,
    h('div', { class: 'pay-split' }, cardAmount.el, cardReference.el),
    summary,
  );

  const modal = createModal({
    title: 'Refund or exchange',
    description: `Sale ${sale.invoiceNumber} at ${sale.branch.name}. Goods come back to ${branch.name}.`,
    size: 'lg',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: () => /** @type {HTMLElement | null} */ (form.querySelector('.refund-line__qty')),
  });
  submit.setAttribute('form', formId);
  cardAmount.input.addEventListener('input', sync);
  sync();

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
