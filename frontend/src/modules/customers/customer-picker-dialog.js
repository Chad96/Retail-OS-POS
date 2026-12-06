import { createCustomer, listCustomers } from '../../core/api/resources.js';
import { h, replaceChildren, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createInput } from '../../components/form/input.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import '../inventory/inventory.css'; // the search result list styles are shared

const SEARCH_DELAY_MS = 250;

/**
 * Choose who a sale is for, or add them on the spot. Entirely optional: closing the dialog
 * leaves the sale as a walk-in. Only a name is needed; a phone number makes them easy to find.
 *
 * @param {{
 *   canCreate: boolean,
 *   onPick: (customer: { id: string, name: string, loyaltyEnrolled: boolean, loyaltyPoints: number }) => void,
 *   onClear?: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openCustomerPickerDialog({ canCreate, onPick, onClear }) {
  let destroyed = false;
  let searchId = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const search = createInput({
    label: 'Find a customer',
    type: 'search',
    icon: 'search',
    placeholder: 'Name or phone number',
    autocomplete: 'off',
  });
  const results = h('ul', { class: 'picker-results', 'aria-label': 'Matching customers' });
  const status = h('p', { class: 'text-muted', role: 'status' });

  /** @param {{ id: string, name: string, loyaltyEnrolled: boolean, loyaltyPoints: number }} customer */
  const choose = (customer) => {
    onPick({
      id: customer.id,
      name: customer.name,
      loyaltyEnrolled: customer.loyaltyEnrolled,
      loyaltyPoints: customer.loyaltyPoints,
    });
    modal.close('picked');
  };

  async function find() {
    const id = ++searchId;
    const query = search.getValue().trim();
    if (query.length < 2) {
      replaceChildren(results);
      status.textContent = 'Type at least two letters or digits to search.';
      return;
    }
    status.textContent = 'Searching';
    try {
      const found = await listCustomers({ query, pageSize: 8 });
      if (destroyed || id !== searchId) return;
      replaceChildren(
        results,
        ...found.items.map((customer) =>
          h(
            'li',
            { class: 'picker-results__item' },
            h(
              'div',
              { class: 'picker-selected__name' },
              h('span', { class: 'person__name' }, customer.name),
              customer.phone ? h('span', { class: 'person__email' }, customer.phone) : null,
            ),
            createButton({
              label: `Use ${customer.name}`,
              size: 'sm',
              onClick: () => choose(customer),
            }),
          ),
        ),
      );
      status.textContent =
        found.items.length === 0
          ? canCreate
            ? 'No one found. You can add them below.'
            : 'No one found.'
          : '';
    } catch (error) {
      if (destroyed || id !== searchId) return;
      status.textContent = describeApiError(error, 'We could not search customers.');
    }
  }
  search.input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void find(), SEARCH_DELAY_MS);
  });

  // ---- Add a new customer ----
  const formId = uniqueId('customer-add');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const name = createInput({ label: 'Name', autocomplete: 'off', attrs: { maxlength: 120 } });
  const phone = createInput({
    label: 'Phone (optional)',
    type: 'tel',
    autocomplete: 'off',
    attrs: { maxlength: 30 },
  });
  const marketing = createCheckbox({
    label: 'Happy to receive offers and news',
    description: 'Only tick this if the customer says yes.',
  });
  const add = createButton({ label: 'Add and use', variant: 'primary', type: 'submit' });
  const form = canCreate
    ? h(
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
            const number = phone.getValue().trim();
            setButtonLoading(add, true);
            try {
              const created = await createCustomer({
                name: trimmed,
                ...(number ? { phone: number } : {}),
                ...(marketing.input.checked ? { marketingConsent: true } : {}),
              });
              toast.success('Customer added', { message: created.name });
              choose(created);
            } catch (error) {
              setButtonLoading(add, false);
              alertSlot.replaceChildren(
                createAlert({ tone: 'danger', message: describeApiError(error) }),
              );
            }
          },
        },
        h('h3', { class: 'dialog-subtitle' }, 'New customer'),
        alertSlot,
        name.el,
        phone.el,
        marketing.el,
        add,
      )
    : null;

  const modal = createModal({
    title: 'Customer',
    description: 'Optional. Leave it out for a walk-in customer.',
    size: 'md',
    content: h('div', { class: 'dialog-form' }, search.el, status, results, form),
    footer: [
      onClear
        ? createButton({
            label: 'Remove customer',
            variant: 'ghost',
            onClick: () => {
              onClear();
              modal.close('cleared');
            },
          })
        : null,
      createButton({ label: 'Close', onClick: () => modal.close('cancel') }),
    ],
    initialFocus: search.input,
    onClose: () => {
      destroyed = true;
      clearTimeout(timer);
    },
  });
  status.textContent = 'Type at least two letters or digits to search.';
  return modal.open();
}
