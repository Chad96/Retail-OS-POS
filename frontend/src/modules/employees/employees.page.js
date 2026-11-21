import { h } from '../../core/dom/h.js';
import {
  listEmployees,
  listInvitations,
  listRoles,
  revokeInvitation,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatDate } from '../../core/format/date.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonDisabled } from '../../components/button/button.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createTable } from '../../components/table/table.js';
import { createTabs } from '../../components/tabs/tabs.js';
import { toast } from '../../components/toast/toast.js';
import { openInviteDialog } from './invite-dialog.js';
import { openMemberDrawer } from './member-drawer.js';
import './employees.css';

const ROLE_TONES = /** @type {Record<string, 'accent' | 'info' | 'neutral'>} */ ({
  owner: 'accent',
  manager: 'info',
});

/**
 * Employees: the team list, and (for people who can manage staff) pending
 * invitations. Buttons are hidden when the role lacks the permission; the
 * server enforces the same rules.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canManage = workspace.can('employees.manage');
    const me = workspace.getState().profile;
    const actorIsOwner = workspace.getActiveMembership()?.role.key === 'owner';
    let destroyed = false;

    /** @type {import('../../core/api/resources.js').Member[]} */
    let members = [];
    /** @type {import('../../core/api/resources.js').Role[]} */
    let roles = [];
    /** @type {import('../../core/api/resources.js').Invitation[]} */
    let invitations = [];

    const branches = () => workspace.getState().branches;
    const branchNames = (/** @type {{ allBranches: boolean, branchIds: string[] }} */ access) => {
      if (access.allBranches) return 'All branches';
      const byId = new Map(branches().map((b) => [b.id, b.name]));
      return access.branchIds.map((id) => byId.get(id) ?? 'Other branch').join(', ') || 'None';
    };
    const roleName = (/** @type {string} */ id) =>
      roles.find((r) => r.id === id)?.name ?? 'Unknown role';

    // ---- Team table ------------------------------------------------------
    const teamTable = createTable({
      caption: 'Employees',
      loading: true,
      rowKey: (member) => member.id,
      columns: [
        {
          key: 'name',
          header: 'Name',
          render: (member) =>
            h(
              'div',
              { class: 'person' },
              h(
                'span',
                { class: 'person__name' },
                member.fullName || member.email || 'Unnamed',
                member.userId === me?.id ? h('span', { class: 'person__you' }, ' (you)') : null,
              ),
              member.email ? h('span', { class: 'person__email' }, member.email) : null,
            ),
        },
        {
          key: 'role',
          header: 'Role',
          render: (member) =>
            createBadge({
              label: member.role.name,
              tone: ROLE_TONES[member.role.key] ?? 'neutral',
            }),
        },
        { key: 'branches', header: 'Branches', render: (member) => branchNames(member) },
        {
          key: 'status',
          header: 'Status',
          render: (member) =>
            member.status === 'active'
              ? createBadge({ label: 'Active', tone: 'success', dot: true })
              : createBadge({ label: 'Disabled', tone: 'warning', dot: true }),
        },
        ...(canManage
          ? [
              {
                key: 'actions',
                header: 'Actions',
                hideHeader: true,
                align: /** @type {const} */ ('end'),
                render: (/** @type {import('../../core/api/resources.js').Member} */ member) =>
                  createButton({
                    label: `Edit ${member.fullName || member.email || 'employee'}`,
                    icon: 'pencil',
                    iconOnly: true,
                    variant: 'ghost',
                    size: 'sm',
                    onClick: () => editMember(member),
                  }),
              },
            ]
          : []),
      ],
      empty: { title: 'No employees yet', icon: 'users' },
    });

    // ---- Invitations table ----------------------------------------------
    const inviteTable = createTable({
      caption: 'Pending invitations',
      loading: true,
      rowKey: (invitation) => invitation.id,
      columns: [
        { key: 'email', header: 'Email' },
        { key: 'role', header: 'Role', render: (invitation) => roleName(invitation.roleId) },
        { key: 'branches', header: 'Branches', render: (invitation) => branchNames(invitation) },
        {
          key: 'expires',
          header: 'Expires',
          render: (invitation) => formatDate(invitation.expiresAt),
        },
        {
          key: 'status',
          header: 'Status',
          render: (invitation) =>
            invitation.status === 'pending'
              ? createBadge({ label: 'Pending', tone: 'info', dot: true })
              : createBadge({ label: 'Expired', tone: 'danger', dot: true }),
        },
        {
          key: 'actions',
          header: 'Actions',
          hideHeader: true,
          align: 'end',
          render: (invitation) =>
            createButton({
              label: `Cancel invitation for ${invitation.email}`,
              icon: 'x',
              iconOnly: true,
              variant: 'ghost',
              size: 'sm',
              onClick: () => cancelInvitation(invitation),
            }),
        },
      ],
      empty: {
        title: 'No pending invitations',
        description: 'Invite someone and their invitation will wait here until they accept it.',
        icon: 'mail',
      },
    });

    // ---- Data loading ----------------------------------------------------
    const showError = (/** @type {unknown} */ error) => {
      const detail = describeApiError(error, 'We could not load this information.');
      teamTable.setError({ description: detail, onRetry: load });
      if (canManage) inviteTable.setError({ description: detail, onRetry: load });
    };

    async function load() {
      teamTable.setLoading(true);
      if (canManage) inviteTable.setLoading(true);
      try {
        const [loadedMembers, loadedRoles, loadedInvitations] = await Promise.all([
          listEmployees(),
          listRoles(),
          canManage ? listInvitations() : Promise.resolve([]),
        ]);
        if (destroyed) return;
        members = loadedMembers;
        roles = loadedRoles;
        invitations = loadedInvitations;
        teamTable.setRows(members);
        if (canManage) inviteTable.setRows(invitations);
        updateInvitationTabLabel();
        // Inviting needs the list of roles, so it only becomes available once loaded.
        if (inviteButton) setButtonDisabled(inviteButton, false);
      } catch (error) {
        if (!destroyed) showError(error);
      }
    }

    // ---- Actions ---------------------------------------------------------
    /** @param {import('../../core/api/resources.js').Member} member */
    function editMember(member) {
      void openMemberDrawer({
        member,
        roles,
        branches: branches(),
        isSelf: member.userId === me?.id,
        actorIsOwner,
        onSaved: () => void load(),
      });
    }

    /** @param {import('../../core/api/resources.js').Invitation} invitation */
    async function cancelInvitation(invitation) {
      const confirmed = await confirmDialog({
        title: 'Cancel this invitation?',
        message: `${invitation.email} will no longer be able to join using the link you sent.`,
        confirmLabel: 'Cancel invitation',
        cancelLabel: 'Keep it',
        tone: 'danger',
      });
      if (!confirmed) return;
      try {
        await revokeInvitation(invitation.id);
        toast.success('Invitation cancelled', { duration: 2500 });
        await load();
      } catch (error) {
        toast.error('Could not cancel the invitation', { message: describeApiError(error) });
      }
    }

    function invite() {
      void openInviteDialog({
        roles,
        branches: branches(),
        canGrantOwner: actorIsOwner,
        onInvited: () => void load(),
      });
    }

    // ---- Layout ----------------------------------------------------------
    const inviteButton = canManage
      ? createButton({
          label: 'Invite employee',
          icon: 'user-plus',
          variant: 'primary',
          disabled: true,
          onClick: invite,
        })
      : null;

    /** @type {HTMLElement | null} */
    let invitationsTab = null;
    function updateInvitationTabLabel() {
      // The tab is [icon][text]; only replace the text node.
      const label = [...(invitationsTab?.childNodes ?? [])].find(
        (node) => node.nodeType === Node.TEXT_NODE,
      );
      if (label) {
        label.textContent = invitations.length
          ? `Invitations (${invitations.length})`
          : 'Invitations';
      }
    }

    const body = canManage
      ? createTabs({
          label: 'Employees sections',
          tabs: [
            { id: 'team', label: 'Team', icon: 'users', render: () => teamTable.el },
            { id: 'invitations', label: 'Invitations', icon: 'mail', render: () => inviteTable.el },
          ],
        })
      : { el: teamTable.el };
    if (canManage) {
      invitationsTab = body.el.querySelector('[data-tab="invitations"]');
    }

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Employees',
          description: 'People who can sign in to this business, and what they can do.',
          actions: inviteButton,
        }),
        body.el,
      ),
    );

    void load();
    return () => {
      destroyed = true;
    };
  },
};
