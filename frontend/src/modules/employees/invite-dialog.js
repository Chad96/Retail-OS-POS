import { h } from '../../core/dom/h.js';
import { createInvitation } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import { applyValidation, validateEmail } from '../../core/forms/validators.js';
import { formatDate } from '../../core/format/date.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import { createBranchAccessField } from './branch-access-field.js';

/**
 * Invite a person: collects email, role and branch access, then shows the
 * one-time invitation link. There is no email delivery yet, so the inviter
 * copies the link and sends it privately.
 *
 * @param {{
 *   roles: import('../../core/api/resources.js').Role[],
 *   branches: import('../../core/api/resources.js').Branch[],
 *   canGrantOwner: boolean,
 *   onInvited: () => void,
 * }} options
 * @returns {Promise<string>} resolves when the dialog closes
 */
export function openInviteDialog({ roles, branches, canGrantOwner, onInvited }) {
  const assignable = roles.filter((role) => canGrantOwner || role.key !== 'owner');
  const defaultRole = assignable.find((role) => role.key === 'cashier') ?? assignable[0];

  const email = createInput({
    label: 'Email address',
    type: 'email',
    autocomplete: 'off',
    hint: 'They must sign up or sign in with exactly this email to accept.',
  });
  const role = createSelect({
    label: 'Role',
    options: assignable.map((r) => ({ value: r.id, label: r.name })),
    value: defaultRole?.id,
  });
  const access = createBranchAccessField({ branches, allBranches: true });
  const alertSlot = h('div');

  const submit = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Create invitation', variant: 'primary', type: 'submit' })
  );
  const cancel = createButton({ label: 'Cancel', onClick: () => modal.close('cancel') });

  const form = h(
    'form',
    {
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();

        const valid = applyValidation([
          { error: validateEmail(email.getValue()), setError: email.setError, focus: email.focus },
        ]);
        const accessError = access.validate();
        if (!valid || accessError) return;

        setButtonLoading(submit, true);
        /** @type {{ token: string, expiresAt: string }} */
        let result;
        // Only the REQUEST is inside the try block. A problem while showing the
        // result must never be reported as "the invitation failed" - it was created.
        try {
          const choice = access.getValue();
          result = await createInvitation({
            email: email.getValue().trim(),
            roleId: role.getValue(),
            allBranches: choice.allBranches,
            branchIds: choice.branchIds,
          });
        } catch (error) {
          setButtonLoading(submit, false);
          if (!applyApiFieldErrors(error, { email })) {
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
          return;
        }
        onInvited();
        showLink(result, email.getValue().trim());
      },
    },
    alertSlot,
    email.el,
    role.el,
    access.el,
  );

  const modal = createModal({
    title: 'Invite an employee',
    description: 'They will get access to this business with the role you choose.',
    content: form,
    footer: [cancel, submit],
    initialFocus: email.input,
  });

  // The submit button lives in the footer, outside the <form>.
  submit.setAttribute('form', 'invite-form');
  form.id = 'invite-form';

  /**
   * @param {{ token: string, expiresAt: string }} result
   * @param {string} address
   */
  function showLink(result, address) {
    const link = `${window.location.origin}/accept-invite#token=${result.token}`;
    const field = createInput({
      label: 'Invitation link',
      value: link,
      readOnly: true,
      hint: `Works once, for ${address} only. Expires ${formatDate(result.expiresAt)}.`,
    });
    const copy = createButton({
      label: 'Copy link',
      icon: 'copy',
      variant: 'primary',
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(link);
          toast.success('Link copied');
        } catch {
          field.input.select();
          toast.info('Press Ctrl+C to copy the selected link');
        }
      },
    });
    field.input.addEventListener('focus', () => field.input.select());

    modal.setContent(
      h(
        'div',
        { class: 'dialog-form' },
        createAlert({
          tone: 'success',
          title: 'Invitation created',
          message: 'Send this link to the person yourself, for example by WhatsApp or email.',
        }),
        field.el,
        createAlert({
          tone: 'warning',
          message:
            'This link is shown only once and cannot be retrieved later. If it is lost, cancel the invitation and create a new one.',
        }),
      ),
    );
    modal.setFooter([createButton({ label: 'Done', onClick: () => modal.close('done') }), copy]);
    copy.focus();
  }

  return modal.open();
}
