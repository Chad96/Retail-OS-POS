import { getPurchasingSettings, updatePurchasingSettings } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * The amount above which a purchase order waits for a manager to approve it. At or
 * below it, submitting an order approves it. Enter 0 to make every order wait.
 * Owners and managers only; the server decides.
 *
 * @param {{ onSaved?: (cents: number) => void }} [options]
 * @returns {Promise<string>}
 */
export function openThresholdDialog({ onSaved } = {}) {
  const formId = uniqueId('threshold-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const amount = createMoneyField({
    label: 'Orders above this need approval (excl. VAT)',
    hint: 'Enter 0 to make every order wait for approval.',
  });
  const submit = createButton({
    label: 'Save',
    variant: 'primary',
    type: 'submit',
    disabled: true,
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
        const value = amount.read();
        if (!value.ok) return;
        setButtonLoading(submit, true);
        try {
          const saved = await updatePurchasingSettings(value.cents);
          modal.close('saved');
          toast.success('Approval limit saved', {
            message:
              saved.approvalThresholdCents === 0
                ? 'Every purchase order now waits for approval.'
                : `Orders above ${formatMoney(saved.approvalThresholdCents)} wait for approval.`,
          });
          onSaved?.(saved.approvalThresholdCents);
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
      'A purchase order at or below this amount is approved as soon as it is submitted. A larger one waits for a manager.',
    ),
    alertSlot,
    amount.el,
  );

  const modal = createModal({
    title: 'Approval limit',
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: amount.input,
  });

  // Show the current limit once it is known.
  void getPurchasingSettings()
    .then((settings) => {
      if (!modal.isOpen()) return;
      amount.setValue((settings.approvalThresholdCents / 100).toFixed(2));
      submit.removeAttribute('disabled');
      submit.removeAttribute('aria-disabled');
    })
    .catch((error) => {
      if (!modal.isOpen()) return;
      alertSlot.replaceChildren(createAlert({ tone: 'danger', message: describeApiError(error) }));
    });

  return modal.open();
}
