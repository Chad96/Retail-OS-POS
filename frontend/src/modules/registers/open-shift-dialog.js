import { openShift } from '../../core/api/resources.js';
import { h, uniqueId } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createMoneyField } from '../../components/form/money-field.js';
import { createSelect } from '../../components/form/select.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Opens a register for the person using it, with the cash counted into the drawer.
 *
 * Only the register and the float are sent. The shift belongs to whoever is
 * signed in, as decided by the server: nothing here names a person or a shift.
 *
 * @param {{
 *   branch: { id: string, name: string },
 *   registers: import('../../core/api/resources.js').Register[],
 *   registerId?: string,
 *   onOpened: (shift: import('../../core/api/resources.js').Shift) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openOpenShiftDialog({ branch, registers, registerId, onOpened }) {
  const free = registers.filter((r) => r.isActive && !r.openShift);
  const formId = uniqueId('open-shift-form');
  const alertSlot = h('div', { 'aria-live': 'polite' });

  const register = createSelect({
    label: 'Register',
    options: free.map((r) => ({ value: r.id, label: r.name })),
    value: free.find((r) => r.id === registerId)?.id ?? free[0]?.id,
  });
  const float = createMoneyField({
    label: 'Cash in the drawer to start with',
    hint: 'Count the notes and coins you are starting with. Enter 0 if the drawer is empty.',
  });

  const submit = createButton({
    label: 'Open register',
    variant: 'primary',
    type: 'submit',
    icon: 'wallet',
    disabled: free.length === 0,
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
        const counted = float.read();
        if (!counted.ok) return;
        setButtonLoading(submit, true);
        try {
          const shift = await openShift({
            registerId: register.getValue(),
            openingFloatCents: counted.cents,
          });
          modal.close('opened');
          toast.success('Register open', { message: `${shift.register.name} is ready to sell.` });
          onOpened(shift);
        } catch (error) {
          setButtonLoading(submit, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
        }
      },
    },
    free.length === 0
      ? createAlert({
          tone: 'warning',
          message:
            'Every register at this branch is already open or switched off. Ask a manager to add or free one.',
        })
      : h(
          'p',
          { class: 'text-muted' },
          `Opening a register at ${branch.name}. Sales you ring up are counted against it until you close it.`,
        ),
    alertSlot,
    free.length > 0 ? register.el : null,
    free.length > 0 ? float.el : null,
  );

  const modal = createModal({
    title: 'Open a register',
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), submit],
    initialFocus: () => (free.length > 0 ? float.input : null),
  });
  return modal.open();
}
