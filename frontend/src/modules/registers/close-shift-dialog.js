import { closeShift } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createInput } from '../../components/form/input.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createModal } from '../../components/overlay/modal.js';
import '../pos/pos.css'; // the payment summary styles are shared
import './registers.css';

/** "R 5,00 short" / "R 5,00 over" / "Exactly right". */
export function describeVariance(/** @type {number} */ varianceCents) {
  if (varianceCents === 0) return 'Exactly right';
  return `${formatMoney(Math.abs(varianceCents))} ${varianceCents < 0 ? 'short' : 'over'}`;
}

/**
 * Closes a register: the person counts the drawer FIRST, and only then is told
 * what was expected. The server works out the expected amount and the
 * difference; a difference needs a reason, which this asks for only when the
 * server says it is needed.
 *
 * @param {{
 *   shift: import('../../core/api/resources.js').Shift,
 *   someoneElses?: boolean,
 *   offline?: import('../../core/offline/offline-service.js').OfflineService,
 *   onClosed: (result: import('../../core/api/resources.js').CloseShiftResult) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openCloseShiftDialog({ shift, someoneElses = false, offline, onClosed }) {
  const formId = uniqueId('close-shift-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });

  const counted = createMoneyField({
    label: 'Cash counted in the drawer',
    hint: 'Count everything in the drawer, including the float you started with. Count it before looking at the till.',
  });
  const reason = createInput({
    label: 'Why is the count different?',
    hint: 'For example "Gave too much change" or "Paid the delivery driver".',
    autocomplete: 'off',
    attrs: { maxlength: 200 },
  });
  const reasonSlot = h('div', { hidden: true }, reason.el);
  const note = createInput({
    label: `Why are you closing ${shift.openedByName ?? 'their'} register?`,
    hint: 'This is recorded with the shift.',
    autocomplete: 'off',
    attrs: { maxlength: 500 },
  });

  const submit = createButton({
    label: 'Close register',
    variant: 'primary',
    type: 'submit',
    icon: 'wallet',
  });
  submit.setAttribute('form', formId);

  // Sales made offline on this device are not in the drawer total until they are sent, so
  // closing now would show a false difference. Ask for them to be sent first.
  const unsentSlot = h('div', { 'aria-live': 'polite' });
  const unsubscribeOffline = offline?.subscribe(showUnsent);
  function showUnsent() {
    const unsent = offline?.getState().queue.unsynced ?? 0;
    submit.disabled = unsent > 0;
    unsentSlot.replaceChildren(
      ...(unsent > 0
        ? [
            createAlert({
              tone: 'warning',
              title: 'Send your offline sales first',
              message: `${unsent} ${unsent === 1 ? 'sale' : 'sales'} made offline on this device ${unsent === 1 ? 'has' : 'have'} not reached the server, so ${unsent === 1 ? 'it is' : 'they are'} not in the drawer total yet. Close the register after ${unsent === 1 ? 'it has' : 'they have'} been sent.`,
            }),
            createButton({
              label: 'Send now',
              size: 'sm',
              icon: 'refresh-cw',
              onClick: () => void offline?.syncNow(),
            }),
          ]
        : []),
    );
  }

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();
        const count = counted.read();
        if (!count.ok) return;
        if (someoneElses && note.getValue().trim() === '') {
          note.setError('Say why you are closing it.');
          note.input.focus();
          return;
        }
        note.setError(null);
        setButtonLoading(submit, true);
        try {
          const result = await closeShift(shift.id, {
            countedCents: count.cents,
            ...(reason.getValue().trim() ? { reason: reason.getValue().trim() } : {}),
            ...(someoneElses && note.getValue().trim() ? { note: note.getValue().trim() } : {}),
          });
          showResult(result);
          onClosed(result);
        } catch (error) {
          setButtonLoading(submit, false);
          const message = describeApiError(error);
          if (/give a reason/i.test(message)) {
            // The count is off: say so, and ask why before closing.
            reasonSlot.hidden = false;
            alertSlot.replaceChildren(createAlert({ tone: 'warning', message }));
            reason.input.focus();
          } else {
            alertSlot.replaceChildren(createAlert({ tone: 'danger', message }));
          }
        }
      },
    },
    h(
      'p',
      { class: 'text-muted' },
      `${shift.register.name} opened ${new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(shift.openedAt))} with ${formatMoney(shift.openingFloatCents)}.`,
    ),
    unsentSlot,
    alertSlot,
    counted.el,
    reasonSlot,
    someoneElses ? note.el : null,
  );

  const modal = createModal({
    title: 'Close register',
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: counted.input,
    onClose: () => unsubscribeOffline?.(),
  });
  showUnsent();

  /** @param {import('../../core/api/resources.js').CloseShiftResult} result */
  function showResult(result) {
    const done = createButton({
      label: 'Done',
      variant: 'primary',
      onClick: () => modal.close('done'),
    });
    modal.setContent(
      h(
        'div',
        { class: 'dialog-form shift-result', role: 'status' },
        h('p', { class: 'shift-result__headline' }, describeVariance(result.varianceCents)),
        h(
          'dl',
          { class: 'pay-summary' },
          row('Expected in the drawer', formatMoney(result.expectedCents)),
          row('You counted', formatMoney(result.countedCents)),
          row('Difference', formatMoney(result.varianceCents), 'pay-summary__row--due'),
        ),
        result.reviewRequired
          ? createAlert({
              tone: 'warning',
              title: 'A manager will review this',
              message: 'The difference is larger than this register allows without a review.',
            })
          : null,
        result.reviewRequired
          ? createBadge({ label: 'Needs review', tone: 'warning', dot: true })
          : null,
      ),
    );
    modal.setFooter(done);
    done.focus();
  }
  return modal.open();
}

/** @param {string} term @param {string} value @param {string} [className] */
function row(term, value, className) {
  return h(
    'div',
    { class: ['pay-summary__row', className] },
    h('dt', null, term),
    h('dd', { class: 'tabular-nums' }, value),
  );
}
