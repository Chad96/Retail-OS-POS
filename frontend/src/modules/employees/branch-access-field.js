import { h } from '../../core/dom/h.js';
import { createCheckbox, createRadioGroup } from '../../components/form/choice.js';

/**
 * "Which branches can this person work in?" - all of them, or a chosen few.
 * Used by the invite dialog and the edit drawer.
 *
 * @param {{
 *   branches: Array<{ id: string, name: string, code: string }>,
 *   allBranches: boolean,
 *   selectedIds?: string[],
 *   disabled?: boolean,
 * }} options
 */
export function createBranchAccessField(options) {
  const selected = new Set(options.selectedIds ?? []);
  let allBranches = options.allBranches;

  const checkboxes = options.branches.map((branch) =>
    createCheckbox({
      label: branch.name,
      description: branch.code,
      value: branch.id,
      checked: selected.has(branch.id),
      disabled: options.disabled,
    }),
  );

  const list = h(
    'div',
    { class: 'branch-access__list' },
    checkboxes.map((checkbox) => checkbox.el),
  );
  const error = h('p', { class: 'field__error', hidden: true });

  /** @param {string | null} message */
  const setError = (message) => {
    error.hidden = !message;
    error.textContent = message ?? '';
  };

  const sync = () => {
    list.hidden = allBranches;
    setError(null);
  };

  const mode = createRadioGroup({
    legend: 'Branch access',
    value: allBranches ? 'all' : 'selected',
    options: [
      {
        value: 'all',
        label: 'All branches',
        description: 'Including branches added later',
        disabled: options.disabled,
      },
      { value: 'selected', label: 'Only selected branches', disabled: options.disabled },
    ],
    onChange: (value) => {
      allBranches = value === 'all';
      sync();
    },
  });

  /** @returns {{ allBranches: boolean, branchIds: string[] }} */
  const getValue = () => ({
    allBranches,
    branchIds: allBranches
      ? []
      : checkboxes
          .filter((checkbox) => checkbox.input.checked)
          .map((checkbox) => checkbox.input.value),
  });

  sync();

  return {
    el: h('div', { class: 'branch-access' }, mode.el, list, error),
    getValue,
    setError,
    /** @returns {string | null} an error when "selected" is chosen but nothing is ticked */
    validate() {
      const value = getValue();
      const message =
        !value.allBranches && value.branchIds.length === 0 ? 'Choose at least one branch.' : null;
      setError(message);
      return message;
    },
  };
}
