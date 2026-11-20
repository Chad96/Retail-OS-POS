import { h } from '../../core/dom/h.js';
import { listBranches } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTable } from '../../components/table/table.js';
import { openBranchDialog } from './branch-dialog.js';

/**
 * Branches of the active business. People only see the branches they have
 * been given access to (enforced by the database); only those with
 * `branches.manage` get the add/edit controls.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canManage = workspace.can('branches.manage');
    let destroyed = false;

    const table = createTable({
      caption: 'Branches',
      loading: true,
      rowKey: (branch) => branch.id,
      columns: [
        {
          key: 'name',
          header: 'Branch',
          render: (branch) =>
            h(
              'div',
              { class: 'person' },
              h('span', { class: 'person__name' }, branch.name),
              branch.address ? h('span', { class: 'person__email' }, branch.address) : null,
            ),
        },
        { key: 'code', header: 'Code', render: (branch) => h('code', null, branch.code) },
        { key: 'phone', header: 'Phone', render: (branch) => branch.phone ?? '—' },
        {
          key: 'status',
          header: 'Status',
          render: (branch) =>
            branch.isActive
              ? createBadge({ label: 'Active', tone: 'success', dot: true })
              : createBadge({ label: 'Inactive', tone: 'neutral', dot: true }),
        },
        ...(canManage
          ? [
              {
                key: 'actions',
                header: 'Actions',
                hideHeader: true,
                align: /** @type {const} */ ('end'),
                render: (/** @type {import('../../core/api/resources.js').Branch} */ branch) =>
                  createButton({
                    label: `Edit ${branch.name}`,
                    icon: 'pencil',
                    iconOnly: true,
                    variant: 'ghost',
                    size: 'sm',
                    onClick: () => void openBranchDialog({ branch, onSaved: () => void load() }),
                  }),
              },
            ]
          : []),
      ],
      empty: {
        title: 'No branches to show',
        description: canManage
          ? 'Add your first branch to start organising stock and sales by location.'
          : 'You have not been given access to any branch yet. Ask an owner or manager.',
        icon: 'store',
      },
    });

    async function load() {
      table.setLoading(true);
      try {
        const branches = await listBranches();
        if (destroyed) return;
        table.setRows(branches);
        // Keep the top-bar branch switcher in step with changes made here.
        void workspace.refreshBranches();
      } catch (error) {
        if (!destroyed) {
          table.setError({
            description: describeApiError(error, 'We could not load your branches.'),
            onRetry: load,
          });
        }
      }
    }

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Branches',
          description: 'The locations your business trades from.',
          actions: canManage
            ? createButton({
                label: 'Add branch',
                icon: 'plus',
                variant: 'primary',
                onClick: () => void openBranchDialog({ onSaved: () => void load() }),
              })
            : null,
        }),
        table.el,
      ),
    );

    void load();
    return () => {
      destroyed = true;
    };
  },
};
