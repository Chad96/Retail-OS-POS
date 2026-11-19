import { h } from '../../../core/dom/h.js';
import { createInput } from '../../../components/form/input.js';
import { createSelect } from '../../../components/form/select.js';
import { createButton, setButtonLoading } from '../../../components/button/button.js';
import { toast } from '../../../components/toast/toast.js';

export function formSections() {
  return [
    {
      id: 'inputs',
      title: 'Inputs & selects',
      description:
        'Labels are always present (visually hidden only where context is obvious). Hints and errors are announced via aria-describedby.',
      render: () =>
        h(
          'div',
          { class: 'gallery-grid' },
          createInput({ label: 'Product name', placeholder: 'e.g. Rooibos tea 80s' }).el,
          createInput({
            label: 'Search',
            type: 'search',
            icon: 'search',
            placeholder: 'Search products…',
          }).el,
          createInput({
            label: 'SKU',
            hint: 'Letters, numbers and dashes only.',
            value: 'RB-TEA-080',
          }).el,
          createInput({
            label: 'Email',
            type: 'email',
            value: 'not-an-email',
            error: 'Enter a valid email address.',
          }).el,
          createInput({
            label: 'Branch code',
            value: 'JHB-01',
            disabled: true,
            hint: 'Set by your administrator.',
          }).el,
          createSelect({
            label: 'VAT category',
            placeholder: 'Choose a category',
            options: [
              { value: 'standard', label: 'Standard rated' },
              { value: 'zero', label: 'Zero rated' },
              { value: 'exempt', label: 'Exempt' },
            ],
          }).el,
        ),
    },
    {
      id: 'form-validation',
      title: 'Form validation',
      description:
        'Client-side checks give fast feedback; the server re-validates everything. Submit with empty fields to see errors.',
      render: () => {
        const name = createInput({ label: 'Full name', required: true, autocomplete: 'name' });
        const email = createInput({
          label: 'Email',
          type: 'email',
          required: true,
          autocomplete: 'email',
        });
        const role = createSelect({
          label: 'Role',
          required: true,
          placeholder: 'Choose a role',
          options: [
            { value: 'cashier', label: 'Cashier' },
            { value: 'manager', label: 'Manager' },
          ],
        });
        const submit = /** @type {HTMLButtonElement} */ (
          createButton({ label: 'Invite employee', type: 'submit', variant: 'primary' })
        );

        const form = h(
          'form',
          {
            class: 'gallery-form',
            novalidate: true,
            onSubmit: (/** @type {SubmitEvent} */ event) => {
              event.preventDefault();
              name.setError(name.getValue().trim() ? null : 'Enter the employee’s name.');
              email.setError(
                /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.getValue())
                  ? null
                  : 'Enter a valid email address.',
              );
              role.setError(role.getValue() ? null : 'Choose a role.');

              const firstInvalid = form.querySelector('[aria-invalid="true"]');
              if (firstInvalid instanceof HTMLElement) {
                firstInvalid.focus();
                return;
              }
              setButtonLoading(submit, true);
              setTimeout(() => {
                setButtonLoading(submit, false);
                toast.success('Form is valid', { message: 'Demo only. Nothing was sent.' });
              }, 1000);
            },
          },
          name.el,
          email.el,
          role.el,
          h(
            'div',
            { class: 'gallery-form__actions' },
            createButton({ label: 'Reset', type: 'reset', variant: 'ghost' }),
            submit,
          ),
        );
        form.addEventListener('reset', () =>
          [name, email, role].forEach((field) => field.setError(null)),
        );
        return form;
      },
    },
  ];
}
