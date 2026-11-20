import { createButton } from '../../components/button/button.js';
import { createDropdown } from '../../components/dropdown/dropdown.js';
import './branch-switcher.css';

/**
 * Top-bar control showing which branch the user is working in, with a menu to
 * change it. The choice is remembered per business on this device. It is a
 * convenience for the UI: later phases that act on a branch (sales, stock)
 * must have the SERVER verify that the user may use that branch.
 *
 * @param {import('../../core/auth/workspace-store.js').WorkspaceStore} workspace
 */
export function createBranchSwitcher(workspace) {
  const trigger = /** @type {HTMLButtonElement} */ (
    createButton({
      label: 'Branch',
      icon: 'store',
      iconEnd: 'chevrons-up-down',
      variant: 'ghost',
      size: 'sm',
      className: 'branch-switcher',
    })
  );

  const dropdown = createDropdown({
    trigger,
    align: 'end',
    label: 'Branch',
    items: () => {
      const { branches, activeBranchId } = workspace.getState();
      const membership = workspace.getActiveMembership();
      /** @type {import('../../components/dropdown/dropdown.js').DropdownEntry[]} */
      const entries = [{ heading: membership ? membership.businessName : 'Branch' }];
      if (branches.length === 0) {
        entries.push({ label: 'No branches available', disabled: true });
      }
      for (const branch of branches) {
        entries.push({
          label: `${branch.name} (${branch.code})`,
          checked: branch.id === activeBranchId,
          onSelect: () => workspace.setActiveBranch(branch.id),
        });
      }
      return entries;
    },
  });

  const sync = () => {
    const { status, branches, activeBranchId } = workspace.getState();
    const active = branches.find((b) => b.id === activeBranchId);
    const label = trigger.querySelector('.btn__label');
    if (label) label.textContent = active?.name ?? 'No branch';
    // Hidden until we know the user's workspace, so it never shows a guess.
    dropdown.el.hidden = status !== 'ready';
    dropdown.refresh();
  };
  sync();
  const unsubscribe = workspace.subscribe(sync);

  return {
    el: dropdown.el,
    destroy() {
      unsubscribe();
      dropdown.destroy();
    },
  };
}
