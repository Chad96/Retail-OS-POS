import { createRegister, updateRegister } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createInput } from '../../components/form/input.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Adds a register (a till) to a branch, or edits one. Owners and managers only:
 * the server decides who may, whatever this shows.
 *
 * @param {{
 *   branch: { id: string, name: string },
 *   register?: import('../../core/api/resources.js').Register,
 *   onSaved: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openRegisterDialog({ branch, register, onSaved }) {
  const formId = uniqueId('register-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const name = createInput({
    label: 'Name',
    hint: 'What staff call it, for example "Till 1" or "Front counter".',
    value: register?.name ?? '',
    autocomplete: 'off',
    attrs: { maxlength: 60 },
  });
  const limit = createMoneyField({
    label: 'Largest difference allowed without a review',
    valueCents: register?.varianceLimitCents ?? 10000,
    hint: 'When the counted cash differs from what was expected by more than this, a manager is asked to review it.',
  });

  const payout = createMoneyField({
    label: 'Most a cashier can take out at once',
    valueCents: register?.payoutLimitCents ?? 20000,
    hint: 'Cash out and payouts above this need a manager to record them.',
  });

  const submit = createButton({
    label: register ? 'Save changes' : 'Add register',
    variant: 'primary',
    type: 'submit',
  });
  submit.setAttribute('form', formId);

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
        if (trimmed.length < 2) {
          name.setError('Enter a name of at least 2 characters.');
          name.input.focus();
          return;
        }
        name.setError(null);
        const allowed = limit.read();
        if (!allowed.ok) return;
        const payoutLimit = payout.read();
        if (!payoutLimit.ok) return;
        setButtonLoading(submit, true);
        try {
          if (register) {
            await updateRegister(register.id, {
              name: trimmed,
              varianceLimitCents: allowed.cents,
              payoutLimitCents: payoutLimit.cents,
            });
          } else {
            await createRegister({
              branchId: branch.id,
              name: trimmed,
              varianceLimitCents: allowed.cents,
              payoutLimitCents: payoutLimit.cents,
            });
          }
          modal.close('saved');
          toast.success(register ? 'Register updated' : 'Register added', { message: trimmed });
          onSaved();
        } catch (error) {
          setButtonLoading(submit, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
        }
      },
    },
    register
      ? null
      : h(
          'p',
          { class: 'text-muted' },
          `Once ${branch.name} has a register, everyone selling there must open one first.`,
        ),
    alertSlot,
    name.el,
    limit.el,
    payout.el,
  );

  const modal = createModal({
    title: register ? 'Edit register' : 'Add a register',
    description: `At ${branch.name}`,
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: name.input,
  });
  return modal.open();
}
