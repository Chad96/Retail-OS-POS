import { createSupplier, updateSupplier } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createInput } from '../../components/form/input.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Adds a supplier, or edits one. Owners and managers only: the server decides who may.
 * Clearing a field removes it.
 *
 * @param {{
 *   supplier?: import('../../core/api/resources.js').Supplier,
 *   canManage?: boolean,
 *   onSaved: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openSupplierDialog({ supplier, canManage = true, onSaved }) {
  const formId = uniqueId('supplier-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const readOnly = Boolean(supplier) && !canManage;

  const field = (
    /** @type {string} */ label,
    /** @type {string | null | undefined} */ value,
    extra = {},
  ) =>
    createInput({
      label,
      value: value ?? '',
      autocomplete: 'off',
      readOnly,
      ...extra,
    });
  const name = field('Name', supplier?.name, { attrs: { maxlength: 120 } });
  const contact = field('Contact person', supplier?.contactName, { attrs: { maxlength: 120 } });
  const phone = field('Phone', supplier?.phone, { type: 'tel', attrs: { maxlength: 30 } });
  const email = field('Email', supplier?.email, { type: 'email', attrs: { maxlength: 254 } });
  const vat = field('VAT number', supplier?.vatNumber, { attrs: { maxlength: 20 } });
  const terms = field('Payment terms', supplier?.paymentTerms, {
    hint: 'For example "30 days from invoice".',
    attrs: { maxlength: 100 },
  });
  const notes = field('Notes', supplier?.notes, { attrs: { maxlength: 1000 } });

  const submit = createButton({
    label: supplier ? 'Save changes' : 'Add supplier',
    variant: 'primary',
    type: 'submit',
  });
  submit.setAttribute('form', formId);

  /** Empty means "none": null clears a stored value, undefined leaves a new supplier without it. */
  const value = (/** @type {ReturnType<typeof createInput>} */ input) => {
    const text = input.getValue().trim();
    return text === '' ? null : text;
  };

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        if (readOnly) return;
        alertSlot.replaceChildren();
        const trimmed = name.getValue().trim();
        if (trimmed.length < 2) {
          name.setError('Enter a name of at least 2 characters.');
          name.input.focus();
          return;
        }
        name.setError(null);
        setButtonLoading(submit, true);
        try {
          if (supplier) {
            await updateSupplier(supplier.id, {
              name: trimmed,
              contactName: value(contact),
              phone: value(phone),
              email: value(email),
              vatNumber: value(vat),
              paymentTerms: value(terms),
              notes: value(notes),
            });
          } else {
            /** @type {Parameters<typeof createSupplier>[0]} */
            const body = { name: trimmed };
            const optional = /** @type {const} */ ([
              ['contactName', contact],
              ['phone', phone],
              ['email', email],
              ['vatNumber', vat],
              ['paymentTerms', terms],
              ['notes', notes],
            ]);
            for (const [key, input] of optional) {
              const text = value(input);
              if (text !== null) body[key] = text;
            }
            await createSupplier(body);
          }
          modal.close('saved');
          toast.success(supplier ? 'Supplier updated' : 'Supplier added', { message: trimmed });
          onSaved();
        } catch (error) {
          setButtonLoading(submit, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
        }
      },
    },
    alertSlot,
    name.el,
    contact.el,
    phone.el,
    email.el,
    vat.el,
    terms.el,
    notes.el,
  );

  const modal = createModal({
    title: supplier ? supplier.name : 'Add a supplier',
    ...(supplier
      ? { description: supplier.isActive ? 'Supplier details' : 'Archived supplier' }
      : {}),
    size: 'md',
    content: form,
    footer: readOnly
      ? createButton({ label: 'Close', onClick: () => modal.close('close') })
      : [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: name.input,
  });
  return modal.open();
}
