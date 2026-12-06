import { createCustomer, updateCustomer } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createInput } from '../../components/form/input.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Adds a customer, or edits one. Only a name is needed; everything else is optional, and
 * a field that is not needed should be left empty (we keep as little as we can). Contact
 * details, VAT number, address and notes are for owners and managers: a cashier sees only
 * name, phone and marketing consent.
 *
 * @param {{
 *   customer?: import('../../core/api/resources.js').CustomerDetail,
 *   canManage: boolean,
 *   onSaved: (customer: import('../../core/api/resources.js').CustomerDetail) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openCustomerDialog({ customer, canManage, onSaved }) {
  const formId = uniqueId('customer-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });

  const field = (
    /** @type {string} */ label,
    /** @type {string | null | undefined} */ value,
    extra = {},
  ) => createInput({ label, value: value ?? '', autocomplete: 'off', ...extra });
  const name = field('Name', customer?.name, { attrs: { maxlength: 120 } });
  const phone = field('Phone', customer?.phone, {
    type: 'tel',
    hint: 'Used to find them quickly at the till. Each number can belong to one customer.',
    attrs: { maxlength: 30 },
  });
  const email = canManage
    ? field('Email', customer?.email, { type: 'email', attrs: { maxlength: 254 } })
    : null;
  const vat = canManage
    ? field('VAT number', customer?.vatNumber, {
        hint: 'Only for customers who need it on a tax invoice.',
        attrs: { maxlength: 20 },
      })
    : null;
  const address = canManage
    ? field('Address', customer?.address, { attrs: { maxlength: 300 } })
    : null;
  const notes = canManage
    ? field('Notes', customer?.notes, {
        hint: 'Visible to owners and managers only. Keep to what you need.',
        attrs: { maxlength: 1000 },
      })
    : null;
  const marketing = createCheckbox({
    label: 'Happy to receive offers and news',
    description:
      'Only tick this if the customer has said yes. Untick it if they change their mind.',
    checked: customer?.marketingConsent ?? false,
  });

  const submit = createButton({
    label: customer ? 'Save changes' : 'Add customer',
    variant: 'primary',
    type: 'submit',
  });
  submit.setAttribute('form', formId);

  /** @param {ReturnType<typeof createInput> | null} input */
  const text = (input) => {
    const value = input?.getValue().trim() ?? '';
    return value === '' ? null : value;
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
        const trimmed = name.getValue().trim();
        if (trimmed === '') {
          name.setError('Enter their name.');
          name.input.focus();
          return;
        }
        name.setError(null);
        setButtonLoading(submit, true);
        try {
          let saved;
          if (customer) {
            saved = await updateCustomer(customer.id, {
              version: customer.version,
              name: trimmed,
              phone: text(phone),
              marketingConsent: marketing.input.checked,
              ...(canManage
                ? {
                    email: text(email),
                    vatNumber: text(vat),
                    address: text(address),
                    notes: text(notes),
                  }
                : {}),
            });
          } else {
            /** @type {Parameters<typeof createCustomer>[0]} */
            const body = { name: trimmed };
            const optional = /** @type {const} */ ([
              ['phone', phone],
              ['email', email],
              ['vatNumber', vat],
              ['address', address],
              ['notes', notes],
            ]);
            for (const [key, input] of optional) {
              const value = text(input);
              if (value !== null) body[key] = value;
            }
            if (marketing.input.checked) body.marketingConsent = true;
            saved = await createCustomer(body);
          }
          modal.close('saved');
          toast.success(customer ? 'Customer updated' : 'Customer added', { message: trimmed });
          onSaved(saved);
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
    phone.el,
    email?.el,
    vat?.el,
    address?.el,
    notes?.el,
    marketing.el,
  );

  const modal = createModal({
    title: customer ? `Edit ${customer.name}` : 'Add a customer',
    size: 'md',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: name.input,
  });
  return modal.open();
}
