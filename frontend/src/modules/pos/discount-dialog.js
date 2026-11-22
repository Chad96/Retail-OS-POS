import { h, uniqueId } from '../../core/dom/h.js';
import { formatMoney } from '../../core/format/money.js';
import { formatCentsForInput, parseMoney } from '../../core/format/money-input.js';
import { createButton } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';

/**
 * Give a discount on one line, or on the whole sale. Only people with the
 * discount permission see this; the server checks the permission again.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   baseCents: number,
 *   current: { type: 'percent' | 'amount', value: number, reason?: string } | null,
 *   askReason: boolean,
 *   onApply: (discount: { type: 'percent' | 'amount', value: number, reason?: string } | null) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openDiscountDialog({ title, description, baseCents, current, askReason, onApply }) {
  const formId = uniqueId('discount-form');

  const type = createSelect({
    label: 'Discount type',
    options: [
      { value: 'percent', label: 'Percentage off (%)' },
      { value: 'amount', label: 'Rand amount off (R)' },
    ],
    value: current?.type ?? 'percent',
    onChange: () => sync(),
  });
  const value = createInput({
    label: 'Amount',
    inputMode: 'decimal',
    autocomplete: 'off',
    value: current
      ? current.type === 'percent'
        ? String(current.value)
        : formatCentsForInput(current.value)
      : '',
  });
  const reason = createInput({
    label: 'Reason (optional)',
    value: current?.reason ?? '',
    hint: 'Shown on the sale record, for example "Damaged box".',
    autocomplete: 'off',
  });
  const preview = h('p', { class: 'discount-preview', 'aria-live': 'polite' });
  const alertSlot = h('div');
  const apply = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Apply discount', variant: 'primary', type: 'submit' })
  );

  /** @returns {{ ok: true, discount: { type: 'percent' | 'amount', value: number }, cents: number } | { ok: false, message: string }} */
  function read() {
    const raw = value.getValue().trim();
    if (type.getValue() === 'percent') {
      const text = raw.replace('%', '').replace(',', '.');
      const percent = Number(text);
      if (raw === '' || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
        return { ok: false, message: 'Enter a percentage above 0 and up to 100.' };
      }
      if (Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-6) {
        return { ok: false, message: 'Use at most 2 decimals.' };
      }
      return {
        ok: true,
        discount: { type: 'percent', value: percent },
        cents: Math.floor((baseCents * Math.round(percent * 100) + 5000) / 10000),
      };
    }
    const money = parseMoney(raw);
    if (!money.ok) return { ok: false, message: money.message };
    if (money.cents === 0) return { ok: false, message: 'Enter an amount above zero.' };
    return { ok: true, discount: { type: 'amount', value: money.cents }, cents: money.cents };
  }

  function sync() {
    value.setError(null);
    const result = read();
    if (!result.ok) {
      preview.textContent = `Price before the discount: ${formatMoney(baseCents)}`;
      return;
    }
    preview.textContent =
      result.cents > baseCents
        ? `That is more than the ${formatMoney(baseCents)} it is taken off.`
        : `${formatMoney(result.cents)} off ${formatMoney(baseCents)}, leaving ${formatMoney(baseCents - result.cents)}`;
  }
  value.input.addEventListener('input', sync);

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();
        const result = read();
        if (!result.ok) {
          value.setError(result.message);
          value.focus();
          return;
        }
        if (result.cents > baseCents) {
          alertSlot.append(
            createAlert({ tone: 'danger', message: 'A discount cannot be more than the price.' }),
          );
          return;
        }
        const note = reason.getValue().trim();
        onApply({ ...result.discount, ...(askReason && note ? { reason: note } : {}) });
        modal.close('applied');
      },
    },
    alertSlot,
    type.el,
    value.el,
    askReason ? reason.el : null,
    preview,
  );

  const modal = createModal({
    title,
    description,
    content: form,
    footer: [
      createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }),
      current
        ? createButton({
            label: 'Remove discount',
            variant: 'ghost',
            onClick: () => {
              onApply(null);
              modal.close('removed');
            },
          })
        : null,
      apply,
    ],
    initialFocus: value.input,
  });
  apply.setAttribute('form', formId);
  sync();

  return modal.open();
}
