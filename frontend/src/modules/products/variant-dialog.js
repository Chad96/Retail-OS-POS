import { h, uniqueId } from '../../core/dom/h.js';
import { addBarcode, addVariant, removeBarcode, updateVariant } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import { applyValidation, validateBarcode, validateSku } from '../../core/forms/validators.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createAlert } from '../../components/feedback/alert.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import { markCatalogueConflict } from './catalogue-options.js';
import './products.css';

/**
 * Add a variant to a product, or edit one (including its barcodes).
 *
 * `onChanged` runs when anything was saved, so the page can refresh.
 *
 * @param {{
 *   product: { id: string, name: string },
 *   variant?: import('../../core/api/resources.js').Variant,
 *   canViewCosts: boolean,
 *   onChanged: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openVariantDialog({ product, variant, canViewCosts, onChanged }) {
  const editing = Boolean(variant);
  const formId = uniqueId('variant-form');
  let changed = false;

  const name = createInput({
    label: 'Variant name',
    value: variant?.name ?? '',
    hint: 'For example 500 ml, Large or Red. Leave empty for a single-variant product.',
    autocomplete: 'off',
  });
  const sku = createInput({
    label: 'SKU',
    value: variant?.sku ?? '',
    hint: 'Must be unique across your business.',
    autocomplete: 'off',
  });
  const price = createMoneyField({
    label: 'Selling price (including VAT)',
    valueCents: variant?.sellingPriceCents,
  });
  const cost = canViewCosts
    ? createMoneyField({
        label: 'Cost price (excl. VAT)',
        optional: true,
        valueCents: variant?.costPriceCents ?? undefined,
        hint: 'What one costs you.',
      })
    : null;
  const firstBarcode = editing
    ? null
    : createInput({
        label: 'Barcode (optional)',
        hint: 'Scan it into this box or type it.',
        autocomplete: 'off',
      });
  const active = createCheckbox({
    label: 'Variant is active',
    description: 'Inactive variants cannot be sold. Their history is kept.',
    checked: variant?.isActive ?? true,
  });
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({
      label: editing ? 'Save changes' : 'Add variant',
      variant: 'primary',
      type: 'submit',
    })
  );

  const barcodeManager = variant
    ? createBarcodeManager({
        variantId: variant.id,
        barcodes: variant.barcodes,
        onChanged: () => {
          changed = true;
        },
      })
    : null;

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();

        const checks = applyValidation([
          { error: validateSku(sku.getValue()), setError: sku.setError, focus: sku.focus },
          ...(firstBarcode
            ? [
                {
                  error: validateBarcode(firstBarcode.getValue()),
                  setError: firstBarcode.setError,
                  focus: firstBarcode.focus,
                },
              ]
            : []),
        ]);
        const sellingPrice = price.read();
        const costPrice = cost ? cost.read() : { ok: true, cents: 0 };
        if (!checks || !sellingPrice.ok || !costPrice.ok) return;

        setButtonLoading(save, true);
        try {
          if (variant) {
            /** @type {Record<string, unknown>} */
            const changes = {};
            if (name.getValue().trim() !== variant.name) changes.name = name.getValue().trim();
            if (sku.getValue().trim() !== variant.sku) changes.sku = sku.getValue().trim();
            if (sellingPrice.cents !== variant.sellingPriceCents) {
              changes.sellingPriceCents = sellingPrice.cents;
            }
            if (cost && costPrice.cents !== (variant.costPriceCents ?? 0)) {
              changes.costPriceCents = costPrice.cents;
            }
            if (active.input.checked !== variant.isActive) changes.isActive = active.input.checked;

            if (Object.keys(changes).length > 0) {
              await updateVariant(variant.id, changes);
              changed = true;
              toast.success('Variant updated', { duration: 2500 });
            }
          } else {
            const code = firstBarcode?.getValue().trim() ?? '';
            await addVariant(product.id, {
              name: name.getValue().trim(),
              sku: sku.getValue().trim(),
              sellingPriceCents: sellingPrice.cents,
              ...(cost ? { costPriceCents: costPrice.cents } : {}),
              barcodes: code ? [code] : [],
            });
            changed = true;
            toast.success('Variant added', { duration: 2500 });
          }
          modal.close('saved');
        } catch (error) {
          setButtonLoading(save, false);
          const marked =
            markCatalogueConflict(error, { sku, barcode: firstBarcode ?? undefined }) ||
            applyApiFieldErrors(error, {
              name,
              sku,
              sellingPriceCents: price,
              costPriceCents: cost ?? price,
              ...(firstBarcode ? { barcodes: firstBarcode } : {}),
            });
          if (!marked) {
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
        }
      },
    },
    alertSlot,
    name.el,
    sku.el,
    h('div', { class: 'form-grid' }, price.el, cost ? cost.el : null),
    firstBarcode ? firstBarcode.el : null,
    editing ? active.el : null,
  );

  const modal = createModal({
    title: editing ? 'Edit variant' : 'Add a variant',
    description: product.name,
    size: 'lg',
    content: [form, barcodeManager?.el],
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: editing ? sku.input : name.input,
    onClose: () => {
      if (changed) onChanged();
    },
  });
  save.setAttribute('form', formId);

  return modal.open();
}

/**
 * Lists a variant's barcodes with remove buttons, and an input to add more.
 * Changes are saved immediately (each barcode is its own small action).
 *
 * @param {{
 *   variantId: string,
 *   barcodes: Array<{ id: string, code: string }>,
 *   onChanged: () => void,
 * }} options
 */
function createBarcodeManager({ variantId, barcodes: initial, onChanged }) {
  let barcodes = [...initial];
  const list = h('ul', { class: 'barcode-list' });
  const input = createInput({
    label: 'Add a barcode',
    hint: 'Scan it into this box or type it, then press Add.',
    autocomplete: 'off',
  });
  const addButton = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Add', icon: 'plus', onClick: () => void add() })
  );

  const render = () => {
    list.replaceChildren(
      ...(barcodes.length === 0
        ? [h('li', { class: 'barcode-list__empty text-muted' }, 'No barcodes yet.')]
        : barcodes.map((barcode) =>
            h(
              'li',
              { class: 'barcode-list__item' },
              h('code', null, barcode.code),
              createButton({
                label: `Remove barcode ${barcode.code}`,
                icon: 'trash-2',
                iconOnly: true,
                variant: 'ghost',
                size: 'sm',
                onClick: () => void remove(barcode),
              }),
            ),
          )),
    );
  };

  async function add() {
    const error =
      validateBarcode(input.getValue()) ?? (input.getValue().trim() ? null : 'Enter a barcode.');
    input.setError(error);
    if (error) {
      input.focus();
      return;
    }
    setButtonLoading(addButton, true);
    try {
      const created = await addBarcode(variantId, input.getValue().trim());
      barcodes = [...barcodes, created];
      input.setValue('');
      onChanged();
      render();
      toast.success('Barcode added', { duration: 2000 });
    } catch (failure) {
      if (!markCatalogueConflict(failure, { barcode: input })) {
        input.setError(describeApiError(failure));
      }
      input.focus();
    } finally {
      setButtonLoading(addButton, false);
    }
  }

  /** @param {{ id: string, code: string }} barcode */
  async function remove(barcode) {
    const confirmed = await confirmDialog({
      title: 'Remove this barcode?',
      message: `Scanning ${barcode.code} will no longer find this item.`,
      confirmLabel: 'Remove barcode',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await removeBarcode(barcode.id);
      barcodes = barcodes.filter((b) => b.id !== barcode.id);
      onChanged();
      render();
      toast.success('Barcode removed', { duration: 2000 });
    } catch (failure) {
      toast.error('Could not remove the barcode', { message: describeApiError(failure) });
    }
  }

  input.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault(); // do not submit the variant form
      void add();
    }
  });

  render();
  return {
    el: h(
      'section',
      { class: 'barcode-manager', 'aria-label': 'Barcodes' },
      h('h3', { class: 'barcode-manager__title' }, 'Barcodes'),
      list,
      h('div', { class: 'barcode-manager__add' }, input.el, addButton),
    ),
  };
}
