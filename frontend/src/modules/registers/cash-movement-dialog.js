import { recordCashMovement } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createRadioGroup } from '../../components/form/choice.js';
import { createInput } from '../../components/form/input.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Records cash going into or out of a drawer without a sale or a refund: a float
 * topped up, a bag taken to the safe, a driver paid. Always with a reason.
 *
 * A cashier may take money out only up to the register's payout limit; above it
 * the server asks for a manager. The limit shown here is a courtesy: the server
 * decides.
 *
 * @param {{
 *   shift: import('../../core/api/resources.js').Shift,
 *   payoutLimitCents?: number,
 *   canApprove?: boolean,
 *   onRecorded: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openCashMovementDialog({
  shift,
  payoutLimitCents,
  canApprove = false,
  onRecorded,
}) {
  const formId = uniqueId('cash-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });

  const kind = createRadioGroup({
    legend: 'What is happening',
    options: [
      {
        value: 'cash_in',
        label: 'Cash in',
        description: 'Money added to the drawer, for example a float top-up.',
      },
      {
        value: 'cash_out',
        label: 'Cash out',
        description: 'Money taken out, for example a bag to the safe.',
      },
      {
        value: 'payout',
        label: 'Pay out',
        description: 'Money paid out of the drawer for an expense.',
      },
    ],
    value: 'cash_in',
  });
  const amount = createMoneyField({ label: 'Amount' });
  const reason = createInput({
    label: 'Reason',
    hint: 'For example "Float top-up", "Safe drop" or "Paid the delivery driver".',
    autocomplete: 'off',
    attrs: { maxlength: 200 },
  });

  const submit = createButton({
    label: 'Record',
    variant: 'primary',
    type: 'submit',
    icon: 'wallet',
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
        const money = amount.read();
        if (!money.ok) return;
        if (money.cents < 1) {
          amount.setError('Enter an amount above zero.');
          return;
        }
        if (reason.getValue().trim() === '') {
          reason.setError('Give a reason.');
          reason.input.focus();
          return;
        }
        reason.setError(null);
        const chosen = /** @type {'cash_in' | 'cash_out' | 'payout'} */ (
          form.querySelector('input[type="radio"]:checked')?.getAttribute('value') ?? 'cash_in'
        );
        setButtonLoading(submit, true);
        try {
          await recordCashMovement(shift.id, {
            kind: chosen,
            amountCents: money.cents,
            reason: reason.getValue().trim(),
          });
          modal.close('recorded');
          toast.success('Recorded', {
            message: `${chosen === 'cash_in' ? 'Cash in' : chosen === 'cash_out' ? 'Cash out' : 'Payout'} of ${formatMoney(money.cents)}.`,
          });
          onRecorded();
        } catch (error) {
          setButtonLoading(submit, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
        }
      },
    },
    h(
      'p',
      { class: 'text-muted' },
      `On ${shift.register.name}. Every movement of cash is recorded with who did it and why.`,
    ),
    alertSlot,
    kind.el,
    amount.el,
    reason.el,
    !canApprove && payoutLimitCents !== undefined
      ? h(
          'p',
          { class: 'text-muted' },
          `You can take out up to ${formatMoney(payoutLimitCents)} at a time. Larger amounts need a manager.`,
        )
      : null,
  );

  const modal = createModal({
    title: 'Cash in or out',
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: amount.input,
  });
  return modal.open();
}
