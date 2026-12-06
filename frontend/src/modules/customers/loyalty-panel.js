import { h, uniqueId } from '../../core/dom/h.js';
import {
  adjustLoyaltyPoints,
  enrolCustomerInLoyalty,
  getLoyaltyLedger,
  removeCustomerFromLoyalty,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createInput } from '../../components/form/input.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createModal } from '../../components/overlay/modal.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });
const REASON = {
  earn: 'Earned',
  redeem: 'Spent on a reward',
  refund: 'Refund',
  adjustment: 'Adjustment',
};

const signed = (/** @type {number} */ points) => (points > 0 ? `+${points}` : String(points));

/**
 * Asks how many points to add or take off, and why. Managers only; the server insists on a
 * reason and will not take a balance below zero.
 *
 * @param {{ customer: import('../../core/api/resources.js').CustomerDetail, onSaved: () => void }} options
 */
function openAdjustDialog({ customer, onSaved }) {
  const formId = uniqueId('adjust-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const points = createInput({
    label: 'Points to add or take off',
    hint: 'Use a minus sign to take points off, for example -20.',
    inputMode: 'numeric',
    autocomplete: 'off',
  });
  const reason = createInput({ label: 'Reason', autocomplete: 'off', attrs: { maxlength: 200 } });
  const submit = createButton({ label: 'Adjust points', variant: 'primary', type: 'submit' });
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
        const amount = Number(points.getValue().trim());
        let ok = true;
        if (!Number.isInteger(amount) || amount === 0) {
          points.setError('Enter a whole number other than zero.');
          ok = false;
        } else points.setError(null);
        const why = reason.getValue().trim();
        if (why === '') {
          reason.setError('Say why you are adjusting the points.');
          ok = false;
        } else reason.setError(null);
        if (!ok) return;
        setButtonLoading(submit, true);
        try {
          await adjustLoyaltyPoints(customer.id, amount, why);
          modal.close('saved');
          toast.success('Points adjusted', { message: `${signed(amount)} points` });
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
    points.el,
    reason.el,
  );
  const modal = createModal({
    title: `Adjust ${customer.name}'s points`,
    description: `Now ${customer.loyaltyPoints} points.`,
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: points.input,
  });
  return modal.open();
}

/**
 * The loyalty section of a customer's page. Everyone who sells sees the balance and can sign a
 * customer up (with their consent); owners and managers also see the points history and can
 * adjust points or take the customer out of the programme.
 *
 * @param {{
 *   customer: import('../../core/api/resources.js').CustomerDetail,
 *   enabled: boolean,
 *   canJoin: boolean,
 *   canManage: boolean,
 *   canAdjust: boolean,
 *   onChanged: () => void,
 *   isDestroyed: () => boolean,
 * }} options
 * @returns {HTMLElement | null}
 */
export function createLoyaltyPanel({
  customer,
  enabled,
  canJoin,
  canManage,
  canAdjust,
  onChanged,
  isDestroyed,
}) {
  if (customer.anonymised) return null;
  if (!enabled && !customer.loyaltyEnrolled) return null;

  const alertSlot = h('div', { 'aria-live': 'polite' });
  const fail = (/** @type {unknown} */ error) =>
    alertSlot.replaceChildren(createAlert({ tone: 'danger', message: describeApiError(error) }));

  /** @type {HTMLElement[]} */
  const body = [alertSlot];

  if (!customer.loyaltyEnrolled) {
    const join = createButton({
      label: 'Join loyalty',
      variant: 'primary',
      icon: 'plus',
      onClick: async () => {
        const ok = await confirmDialog({
          title: `Add ${customer.name} to loyalty?`,
          message:
            'Only do this if the customer has agreed. Their purchases will then earn points they can spend on rewards, and we record that they agreed.',
          confirmLabel: 'They agreed',
        });
        if (!ok) return;
        try {
          await enrolCustomerInLoyalty(customer.id);
          toast.success('Joined loyalty', { message: customer.name });
          onChanged();
        } catch (error) {
          fail(error);
        }
      },
    });
    body.push(
      h('p', { class: 'text-muted' }, 'Not in the loyalty programme.'),
      canJoin ? h('div', null, join) : h('span'),
    );
  } else {
    body.push(
      h('p', null, h('strong', { class: 'tabular-nums' }, `${customer.loyaltyPoints} points`)),
    );
    if (canManage || canAdjust) {
      const actions = h('div', { class: 'row-actions' });
      if (canAdjust) {
        actions.append(
          createButton({
            label: 'Adjust points',
            onClick: () => void openAdjustDialog({ customer, onSaved: onChanged }),
          }),
        );
      }
      if (canManage) {
        actions.append(
          createButton({
            label: 'Remove from loyalty',
            variant: 'ghost',
            onClick: async () => {
              const ok = await confirmDialog({
                title: `Remove ${customer.name} from loyalty?`,
                message: `Their ${customer.loyaltyPoints} points are forfeited and they stop earning. The history is kept.`,
                confirmLabel: 'Remove',
                tone: 'danger',
              });
              if (!ok) return;
              try {
                await removeCustomerFromLoyalty(customer.id);
                toast.info('Removed from loyalty');
                onChanged();
              } catch (error) {
                fail(error);
              }
            },
          }),
        );
      }
      body.push(actions);
    }
    if (canAdjust) {
      const table = createTable({
        caption: `Points history for ${customer.name}`,
        loading: true,
        rowKey: (item) => item.id,
        empty: { title: 'No points yet', icon: 'gift' },
        columns: [
          { key: 'when', header: 'When', render: (i) => when.format(new Date(i.createdAt)) },
          {
            key: 'what',
            header: 'What',
            render: (i) =>
              [REASON[i.reason], i.invoiceNumber ?? i.note].filter(Boolean).join(' - '),
          },
          { key: 'points', header: 'Points', align: 'end', render: (i) => signed(i.points) },
        ],
      });
      getLoyaltyLedger(customer.id, { pageSize: 50 })
        .then((result) => {
          if (!isDestroyed()) table.setRows(result.items);
        })
        .catch((error) => {
          if (!isDestroyed()) {
            table.setError({
              description: describeApiError(error, 'We could not load the history.'),
            });
          }
        });
      body.push(table.el);
    }
  }

  return h(
    'section',
    { class: 'surface po-panel', 'aria-labelledby': 'cu-loyalty' },
    h('h2', { id: 'cu-loyalty', class: 'po-panel__title' }, 'Loyalty'),
    ...body,
  );
}
