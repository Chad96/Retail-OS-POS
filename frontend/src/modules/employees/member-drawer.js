import { h } from '../../core/dom/h.js';
import { updateEmployee } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createSelect } from '../../components/form/select.js';
import { createRadioGroup } from '../../components/form/choice.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createDrawer } from '../../components/overlay/drawer.js';
import { toast } from '../../components/toast/toast.js';
import { createBranchAccessField } from './branch-access-field.js';

/**
 * Edit one employee's role, status and branch access.
 *
 * The UI disables what the server would refuse anyway (editing yourself, or
 * touching an owner as a non-owner). The server is the real enforcement; this
 * only avoids offering actions that cannot succeed.
 *
 * @param {{
 *   member: import('../../core/api/resources.js').Member,
 *   roles: import('../../core/api/resources.js').Role[],
 *   branches: import('../../core/api/resources.js').Branch[],
 *   isSelf: boolean,
 *   actorIsOwner: boolean,
 *   onSaved: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openMemberDrawer({ member, roles, branches, isSelf, actorIsOwner, onSaved }) {
  const targetIsOwner = member.role.key === 'owner';
  const lockAccountControls = isSelf || (targetIsOwner && !actorIsOwner);

  const assignable = roles.filter(
    (role) => actorIsOwner || role.key !== 'owner' || role.id === member.role.id,
  );
  const role = createSelect({
    label: 'Role',
    options: assignable.map((r) => ({ value: r.id, label: r.name })),
    value: member.role.id,
    disabled: lockAccountControls,
  });
  const status = createRadioGroup({
    legend: 'Account status',
    value: member.status,
    options: [
      {
        value: 'active',
        label: 'Active',
        description: 'Can sign in and work',
        disabled: lockAccountControls,
      },
      {
        value: 'disabled',
        label: 'Disabled',
        description: 'Cannot sign in to this business. Can be re-enabled.',
        disabled: lockAccountControls,
      },
    ],
  });
  const access = createBranchAccessField({
    branches,
    allBranches: member.allBranches,
    selectedIds: member.branchIds,
  });
  const alertSlot = h('div');

  const note = lockAccountControls
    ? createAlert({
        tone: 'info',
        message: isSelf
          ? 'You cannot change your own role or status. Another owner can do this for you.'
          : 'Only an owner can change an owner’s role or status.',
      })
    : null;

  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Save changes', variant: 'primary', type: 'submit' })
  );

  const form = h(
    'form',
    {
      id: 'member-form',
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();
        if (access.validate()) return;

        /** @type {Record<string, unknown>} */
        const body = {};
        if (role.getValue() !== member.role.id) body.roleId = role.getValue();
        if (status.getValue() !== member.status) body.status = status.getValue();

        const choice = access.getValue();
        const accessChanged =
          choice.allBranches !== member.allBranches ||
          (!choice.allBranches &&
            (choice.branchIds.length !== member.branchIds.length ||
              choice.branchIds.some((id) => !member.branchIds.includes(id))));
        if (accessChanged) {
          body.allBranches = choice.allBranches;
          body.branchIds = choice.branchIds;
        }

        if (Object.keys(body).length === 0) {
          drawer.close('unchanged');
          return;
        }

        setButtonLoading(save, true);
        try {
          await updateEmployee(member.id, body);
          toast.success('Changes saved', { duration: 2500 });
          onSaved();
          drawer.close('saved');
        } catch (error) {
          setButtonLoading(save, false);
          alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
        }
      },
    },
    alertSlot,
    note,
    role.el,
    status.el,
    access.el,
  );

  const drawer = createDrawer({
    title: member.fullName || member.email || 'Employee',
    description: member.email ?? undefined,
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => drawer.close('cancel') }), save],
  });
  save.setAttribute('form', 'member-form');

  return drawer.open();
}
