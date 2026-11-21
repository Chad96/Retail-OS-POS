import { h, uniqueId } from '../../core/dom/h.js';
import { adjustStock, setReorderLevel } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatQuantity, parseQuantity, quantityForInput } from '../../core/format/quantity.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createTextarea } from '../../components/form/textarea.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import { unitLabel } from '../products/catalogue-options.js';
import { ADJUSTMENT_REASONS, itemName } from './stock-options.js';
import './inventory.css';

/**
 * Add or remove stock for one item in one branch, with a reason.
 * Every change becomes a permanent line in the item's history.
 *
 * @param {{
 *   branch: { id: string, name: string },
 *   item: import('../../core/api/resources.js').StockItem,
 *   onChanged: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openAdjustStockDialog({ branch, item, onChanged }) {
  const formId = uniqueId('adjust-form');
  const unit = unitLabel(item.unit).toLowerCase();

  const reason = createSelect({
    label: 'What happened?',
    options: ADJUSTMENT_REASONS.map(({ value, label }) => ({ value, label })),
    value: item.quantity === 0 ? 'opening_balance' : 'stock_in',
    onChange: () => sync(),
  });
  const direction = createSelect({
    label: 'Direction',
    options: [
      { value: '1', label: 'Add to stock' },
      { value: '-1', label: 'Remove from stock' },
    ],
    value: '1',
    onChange: () => sync(),
  });
  const quantity = createInput({
    label: `Quantity (${unit})`,
    inputMode: 'decimal',
    autocomplete: 'off',
    placeholder: '0',
    onInput: () => sync(),
  });
  const note = createTextarea({ label: 'Note (optional)', maxLength: 500 });
  const preview = h('p', { class: 'adjust-preview', 'aria-live': 'polite' });
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Save', variant: 'primary', type: 'submit' })
  );

  const rule = () => ADJUSTMENT_REASONS.find((r) => r.value === reason.getValue());
  const signNow = () => {
    const current = rule();
    if (!current) return 1;
    return current.sign === 0 ? Number(direction.getValue()) : current.sign;
  };

  /** Shows the direction choice only when needed, and a preview of the new level. */
  function sync() {
    direction.el.hidden = rule()?.sign !== 0;
    const parsed = parseQuantity(quantity.getValue());
    if (!parsed.ok || parsed.quantity === 0) {
      preview.textContent = `Now in stock: ${formatQuantity(item.quantity)} ${unit}`;
      return;
    }
    const next = Math.round((item.quantity + signNow() * parsed.quantity) * 1000) / 1000;
    preview.textContent =
      next < 0
        ? `That is more than the ${formatQuantity(item.quantity)} ${unit} in stock.`
        : `Now ${formatQuantity(item.quantity)}, after this ${formatQuantity(next)} ${unit}`;
  }

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();

        const parsed = parseQuantity(quantity.getValue());
        const zero = parsed.ok && parsed.quantity === 0;
        quantity.setError(
          parsed.ok ? (zero ? 'Enter a quantity above zero.' : null) : parsed.message,
        );
        const needsNote = reason.getValue() === 'correction' && note.getValue().trim() === '';
        note.setError(needsNote ? 'Say why you are correcting the count.' : null);
        if (!parsed.ok || zero) {
          quantity.focus();
          return;
        }
        if (needsNote) {
          note.focus();
          return;
        }

        setButtonLoading(save, true);
        try {
          await adjustStock({
            branchId: branch.id,
            variantId: item.variantId,
            quantity: signNow() * parsed.quantity,
            reason: reason.getValue(),
            ...(note.getValue().trim() ? { note: note.getValue().trim() } : {}),
          });
          toast.success('Stock updated', { duration: 2500 });
          modal.close('saved');
          onChanged();
        } catch (error) {
          setButtonLoading(save, false);
          alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
        }
      },
    },
    alertSlot,
    reason.el,
    direction.el,
    quantity.el,
    preview,
    note.el,
  );

  const modal = createModal({
    title: 'Change stock',
    description: `${itemName(item)} at ${branch.name}`,
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: quantity.input,
  });
  save.setAttribute('form', formId);
  sync();

  return modal.open();
}

/**
 * Set (or clear) the level at which an item is flagged as low.
 *
 * @param {{
 *   branch: { id: string, name: string },
 *   item: import('../../core/api/resources.js').StockItem,
 *   onChanged: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openReorderLevelDialog({ branch, item, onChanged }) {
  const formId = uniqueId('reorder-form');
  const unit = unitLabel(item.unit).toLowerCase();
  const level = createInput({
    label: `Reorder level (${unit})`,
    inputMode: 'decimal',
    autocomplete: 'off',
    value: item.reorderLevel === null ? '' : quantityForInput(item.reorderLevel),
    hint: 'The item is flagged as low when stock reaches this level. Leave empty for no alert.',
  });
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Save', variant: 'primary', type: 'submit' })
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
        const raw = level.getValue().trim();
        /** @type {number | null} */
        let reorderLevel = null;
        if (raw !== '') {
          const parsed = parseQuantity(raw);
          if (!parsed.ok) {
            level.setError(parsed.message);
            level.focus();
            return;
          }
          reorderLevel = parsed.quantity;
        }
        level.setError(null);

        setButtonLoading(save, true);
        try {
          await setReorderLevel({ branchId: branch.id, variantId: item.variantId, reorderLevel });
          toast.success(reorderLevel === null ? 'Reorder level cleared' : 'Reorder level saved', {
            duration: 2500,
          });
          modal.close('saved');
          onChanged();
        } catch (error) {
          setButtonLoading(save, false);
          alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
        }
      },
    },
    alertSlot,
    level.el,
  );

  const modal = createModal({
    title: 'Reorder level',
    description: `${itemName(item)} at ${branch.name}`,
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: level.input,
  });
  save.setAttribute('form', formId);

  return modal.open();
}
