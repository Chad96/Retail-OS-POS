import { h, uniqueId } from '../../core/dom/h.js';
import { createProduct, updateProduct } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import {
  applyValidation,
  validateBarcode,
  validateSku,
  validateText,
} from '../../core/forms/validators.js';
import { formatBps } from '../../core/format/percent.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createTextarea } from '../../components/form/textarea.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import {
  UNIT_OPTIONS,
  categoryOptions,
  markCatalogueConflict,
  taxCategoryOptions,
} from './catalogue-options.js';
import './products.css';

/**
 * Create a product with its first (default) variant, price and optional barcode.
 *
 * @param {{
 *   categories: import('../../core/api/resources.js').Category[],
 *   taxCategories: import('../../core/api/resources.js').TaxCategory[],
 *   canViewCosts: boolean,
 *   onCreated: (result: { productId: string, variantId: string }) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openCreateProductDialog({ categories, taxCategories, canViewCosts, onCreated }) {
  const formId = uniqueId('product-form');
  const standard = taxCategories.find((t) => t.treatment === 'standard' && t.isActive);

  const name = createInput({ label: 'Product name', placeholder: 'e.g. Rooibos tea 80s' });
  const category = createSelect({
    label: 'Category',
    options: categoryOptions(categories),
    value: '',
  });
  const vat = createSelect({
    label: 'VAT category',
    options: taxCategoryOptions(taxCategories, formatBps),
    value: standard?.id,
  });
  const unit = createSelect({ label: 'Sold by', options: UNIT_OPTIONS, value: 'each' });
  const trackStock = createCheckbox({
    label: 'Track stock for this product',
    description: 'Turn this off for services or items you do not count.',
    checked: true,
  });
  const sku = createInput({
    label: 'SKU',
    hint: 'Your own short code for this item. It must be unique.',
    autocomplete: 'off',
  });
  const price = createMoneyField({ label: 'Selling price (including VAT)' });
  const cost = canViewCosts
    ? createMoneyField({
        label: 'Cost price (excl. VAT)',
        optional: true,
        hint: 'What one costs you. Leave empty if you do not know yet.',
      })
    : null;
  const barcode = createInput({
    label: 'Barcode (optional)',
    hint: 'Scan it into this box or type it. You can add more later.',
    autocomplete: 'off',
  });
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Create product', variant: 'primary', type: 'submit' })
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

        const checks = applyValidation([
          {
            error: validateText(name.getValue(), 'a product name', { max: 160 }),
            setError: name.setError,
            focus: name.focus,
          },
          { error: validateSku(sku.getValue()), setError: sku.setError, focus: sku.focus },
          {
            error: validateBarcode(barcode.getValue()),
            setError: barcode.setError,
            focus: barcode.focus,
          },
        ]);
        const sellingPrice = price.read();
        const costPrice = cost ? cost.read() : { ok: true, cents: 0 };
        if (!checks || !sellingPrice.ok || !costPrice.ok) return;

        setButtonLoading(save, true);
        try {
          const code = barcode.getValue().trim();
          const result = await createProduct({
            name: name.getValue().trim(),
            categoryId: category.getValue() || null,
            taxCategoryId: vat.getValue(),
            unit: unit.getValue(),
            trackStock: trackStock.input.checked,
            sku: sku.getValue().trim(),
            sellingPriceCents: sellingPrice.cents,
            ...(cost ? { costPriceCents: costPrice.cents } : {}),
            barcodes: code ? [code] : [],
          });
          toast.success('Product created', { duration: 2500 });
          modal.close('created');
          onCreated(result);
        } catch (error) {
          setButtonLoading(save, false);
          const marked =
            markCatalogueConflict(error, { sku, barcode }) ||
            applyApiFieldErrors(error, {
              name,
              sku,
              sellingPriceCents: price,
              costPriceCents: cost ?? price,
              barcodes: barcode,
            });
          if (!marked) {
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
        }
      },
    },
    alertSlot,
    name.el,
    h('div', { class: 'form-grid' }, category.el, vat.el),
    h(
      'div',
      { class: 'form-grid' },
      unit.el,
      h('div', { class: 'form-grid__check' }, trackStock.el),
    ),
    h('div', { class: 'form-grid' }, sku.el, barcode.el),
    h('div', { class: 'form-grid' }, price.el, cost ? cost.el : null),
  );

  const modal = createModal({
    title: 'New product',
    description: 'You can add variants (sizes, colours) and more barcodes afterwards.',
    size: 'lg',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: name.input,
  });
  save.setAttribute('form', formId);

  return modal.open();
}

/**
 * Edit a product's details (not its variants, prices or barcodes).
 *
 * @param {{
 *   product: import('../../core/api/resources.js').ProductDetail,
 *   categories: import('../../core/api/resources.js').Category[],
 *   taxCategories: import('../../core/api/resources.js').TaxCategory[],
 *   onSaved: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openEditProductDialog({ product, categories, taxCategories, onSaved }) {
  const formId = uniqueId('product-edit-form');

  const name = createInput({ label: 'Product name', value: product.name });
  const description = createTextarea({
    label: 'Description (optional)',
    value: product.description ?? '',
    maxLength: 2000,
  });
  const category = createSelect({
    label: 'Category',
    options: categoryOptions(categories, product.category?.id ?? null),
    value: product.category?.id ?? '',
  });
  const vat = createSelect({
    label: 'VAT category',
    options: taxCategoryOptions(
      taxCategories.filter((t) => t.isActive || t.id === product.taxCategory.id),
      formatBps,
    ),
    value: product.taxCategory.id,
  });
  const unit = createSelect({ label: 'Sold by', options: UNIT_OPTIONS, value: product.unit });
  const trackStock = createCheckbox({
    label: 'Track stock for this product',
    checked: product.trackStock,
  });
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Save changes', variant: 'primary', type: 'submit' })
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

        const valid = applyValidation([
          {
            error: validateText(name.getValue(), 'a product name', { max: 160 }),
            setError: name.setError,
            focus: name.focus,
          },
        ]);
        if (!valid) return;

        // Send only what changed.
        /** @type {Record<string, unknown>} */
        const changes = {};
        if (name.getValue().trim() !== product.name) changes.name = name.getValue().trim();
        const newDescription = description.getValue().trim();
        if (newDescription !== (product.description ?? '')) {
          changes.description = newDescription === '' ? null : newDescription;
        }
        const newCategory = category.getValue() || null;
        if (newCategory !== (product.category?.id ?? null)) changes.categoryId = newCategory;
        if (vat.getValue() !== product.taxCategory.id) changes.taxCategoryId = vat.getValue();
        if (unit.getValue() !== product.unit) changes.unit = unit.getValue();
        if (trackStock.input.checked !== product.trackStock) {
          changes.trackStock = trackStock.input.checked;
        }

        if (Object.keys(changes).length === 0) {
          modal.close('unchanged');
          return;
        }

        setButtonLoading(save, true);
        try {
          await updateProduct(product.id, changes);
          toast.success('Product updated', { duration: 2500 });
          modal.close('saved');
          onSaved();
        } catch (error) {
          setButtonLoading(save, false);
          if (!applyApiFieldErrors(error, { name, description })) {
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
        }
      },
    },
    alertSlot,
    name.el,
    description.el,
    h('div', { class: 'form-grid' }, category.el, vat.el),
    h(
      'div',
      { class: 'form-grid' },
      unit.el,
      h('div', { class: 'form-grid__check' }, trackStock.el),
    ),
  );

  const modal = createModal({
    title: 'Edit product',
    size: 'lg',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: name.input,
  });
  save.setAttribute('form', formId);

  return modal.open();
}
