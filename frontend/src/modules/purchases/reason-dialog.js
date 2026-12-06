import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createInput } from '../../components/form/input.js';
import { createModal } from '../../components/overlay/modal.js';

/**
 * Asks for a reason, then does something with it (decline an order, cancel one).
 * A failure from the server is shown in the dialog, so the person can read it and
 * try again without losing what they typed.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   label: string,
 *   hint?: string,
 *   confirmLabel: string,
 *   tone?: 'primary' | 'danger',
 *   required?: boolean,
 *   onSubmit: (reason: string) => Promise<void>,
 * }} options
 * @returns {Promise<string>} Resolves with how the dialog closed ('done' when it went through).
 */
export function openReasonDialog({
  title,
  description,
  label,
  hint,
  confirmLabel,
  tone = 'primary',
  required = true,
  onSubmit,
}) {
  const formId = uniqueId('reason-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });
  const reason = createInput({
    label,
    ...(hint ? { hint } : {}),
    autocomplete: 'off',
    attrs: { maxlength: 200 },
  });
  const submit = createButton({
    label: confirmLabel,
    variant: tone === 'danger' ? 'danger' : 'primary',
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
        const text = reason.getValue().trim();
        if (required && text === '') {
          reason.setError('Give a reason.');
          reason.input.focus();
          return;
        }
        reason.setError(null);
        setButtonLoading(submit, true);
        try {
          await onSubmit(text);
          modal.close('done');
        } catch (error) {
          setButtonLoading(submit, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
        }
      },
    },
    alertSlot,
    reason.el,
  );

  const modal = createModal({
    title,
    ...(description ? { description } : {}),
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Back', onClick: () => modal.close('cancel') }), submit],
    initialFocus: reason.input,
  });
  return modal.open();
}
