import { h } from '../../core/dom/h.js';
import { createBranch, updateBranch } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import { applyValidation, validateBranchCode, validateText } from '../../core/forms/validators.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Create or edit a branch. The code is fixed once a branch exists (other
 * records will refer to it), so it is read-only when editing.
 *
 * @param {{
 *   branch?: import('../../core/api/resources.js').Branch,
 *   onSaved: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openBranchDialog({ branch, onSaved }) {
  const editing = Boolean(branch);

  const name = createInput({ label: 'Branch name', value: branch?.name ?? '' });
  const code = createInput({
    label: 'Code',
    value: branch?.code ?? '',
    readOnly: editing,
    hint: editing ? 'The code cannot be changed.' : 'Short and unique, e.g. JHB-02.',
  });
  const address = createInput({
    label: 'Address (optional)',
    value: branch?.address ?? '',
    autocomplete: 'off',
  });
  const phone = createInput({
    label: 'Phone (optional)',
    type: 'tel',
    value: branch?.phone ?? '',
    autocomplete: 'off',
  });
  const active = createCheckbox({
    label: 'Branch is active',
    description: 'Inactive branches cannot be selected for new work.',
    checked: branch?.isActive ?? true,
  });
  const alertSlot = h('div');

  const save = /** @type {HTMLButtonElement} */ (
    createButton({
      label: editing ? 'Save changes' : 'Add branch',
      variant: 'primary',
      type: 'submit',
    })
  );

  const form = h(
    'form',
    {
      id: 'branch-form',
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();

        const valid = applyValidation([
          {
            error: validateText(name.getValue(), 'a branch name', { min: 2 }),
            setError: name.setError,
            focus: name.focus,
          },
          ...(editing
            ? []
            : [
                {
                  error: validateBranchCode(code.getValue()),
                  setError: code.setError,
                  focus: code.focus,
                },
              ]),
        ]);
        if (!valid) return;

        setButtonLoading(save, true);
        try {
          if (branch) {
            await updateBranch(branch.id, {
              name: name.getValue().trim(),
              address: address.getValue().trim() || null,
              phone: phone.getValue().trim() || null,
              isActive: active.input.checked,
            });
          } else {
            await createBranch({
              name: name.getValue().trim(),
              code: code.getValue().trim(),
              ...(address.getValue().trim() ? { address: address.getValue().trim() } : {}),
              ...(phone.getValue().trim() ? { phone: phone.getValue().trim() } : {}),
            });
          }
          toast.success(editing ? 'Branch updated' : 'Branch added', { duration: 2500 });
          onSaved();
          modal.close('saved');
        } catch (error) {
          setButtonLoading(save, false);
          const marked =
            applyApiFieldErrors(error, { name, code, address, phone }) ||
            // A duplicate code comes back as a 409 conflict.
            (!editing && markDuplicateCode(error, code));
          if (!marked) {
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
        }
      },
    },
    alertSlot,
    name.el,
    code.el,
    address.el,
    phone.el,
    editing ? active.el : null,
  );

  const modal = createModal({
    title: editing ? 'Edit branch' : 'Add a branch',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: name.input,
  });
  save.setAttribute('form', 'branch-form');

  return modal.open();
}

/**
 * @param {unknown} error
 * @param {{ setError: (message: string | null) => void, focus: () => void }} code
 */
function markDuplicateCode(error, code) {
  if (error instanceof Error && 'status' in error && error.status === 409) {
    code.setError('Another branch already uses this code.');
    code.focus();
    return true;
  }
  return false;
}
