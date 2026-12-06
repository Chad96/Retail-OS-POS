import { createLoyaltyReward, updateLoyaltyReward } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createInput } from '../../components/form/input.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Adds or edits a loyalty reward: a fixed amount off the whole sale for a number of points.
 *
 * @param {{
 *   reward?: import('../../core/api/resources.js').LoyaltyReward,
 *   onSaved: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openRewardDialog({ reward, onSaved }) {
  const formId = uniqueId('reward-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const name = createInput({
    label: 'Name',
    value: reward?.name ?? '',
    hint: 'What the cashier and customer see, for example "R10 off".',
    autocomplete: 'off',
    attrs: { maxlength: 60 },
  });
  const cost = createInput({
    label: 'Points needed',
    value: reward ? String(reward.pointsCost) : '',
    inputMode: 'numeric',
    autocomplete: 'off',
  });
  const value = createMoneyField({
    label: 'Taken off the sale',
    ...(reward ? { valueCents: reward.discountCents } : {}),
    hint: 'A fixed amount off the whole sale, VAT included.',
  });
  const submit = createButton({
    label: reward ? 'Save changes' : 'Add reward',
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
        let ok = true;
        if (trimmed === '') {
          name.setError('Give the reward a name.');
          ok = false;
        } else name.setError(null);
        const points = Number(cost.getValue().trim());
        if (!Number.isInteger(points) || points < 1 || points > 1_000_000) {
          cost.setError('Enter a whole number of points, for example 100.');
          ok = false;
        } else cost.setError(null);
        const amount = value.read();
        if (!amount.ok || amount.cents < 1) ok = false;
        if (!ok || !amount.ok) return;
        setButtonLoading(submit, true);
        try {
          const body = { name: trimmed, pointsCost: points, discountCents: amount.cents };
          if (reward) await updateLoyaltyReward(reward.id, body);
          else await createLoyaltyReward(body);
          modal.close('saved');
          toast.success(reward ? 'Reward updated' : 'Reward added', { message: trimmed });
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
    cost.el,
    value.el,
  );

  const modal = createModal({
    title: reward ? `Edit ${reward.name}` : 'Add a reward',
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: name.input,
  });
  return modal.open();
}
