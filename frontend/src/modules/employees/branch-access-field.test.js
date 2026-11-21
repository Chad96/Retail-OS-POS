import { describe, expect, it } from 'vitest';
import { createBranchAccessField } from './branch-access-field.js';

const branches = [
  { id: 'b1', name: 'Main', code: 'MAIN' },
  { id: 'b2', name: 'North', code: 'NTH' },
];

const click = (el) => el.dispatchEvent(new Event('change', { bubbles: true }));

describe('branch access field', () => {
  it('starts on "all branches" and hides the branch list', () => {
    const field = createBranchAccessField({ branches, allBranches: true });
    expect(field.getValue()).toEqual({ allBranches: true, branchIds: [] });
    expect(field.el.querySelector('.branch-access__list')?.hidden).toBe(true);
    expect(field.validate()).toBeNull();
  });

  it('reveals the list for "selected" and returns only the ticked branches', () => {
    const field = createBranchAccessField({ branches, allBranches: false, selectedIds: ['b2'] });
    expect(field.el.querySelector('.branch-access__list')?.hidden).toBe(false);
    expect(field.getValue()).toEqual({ allBranches: false, branchIds: ['b2'] });
  });

  it('refuses "selected" with nothing ticked and shows why', () => {
    const field = createBranchAccessField({ branches, allBranches: false });
    expect(field.validate()).toBe('Choose at least one branch.');
    const error = field.el.querySelector('.field__error');
    expect(error?.hidden).toBe(false);
    expect(error?.textContent).toBe('Choose at least one branch.');

    const first = field.el.querySelector('input[type="checkbox"]');
    first.checked = true;
    expect(field.validate()).toBeNull();
    expect(error?.hidden).toBe(true);
  });

  it('switching modes updates the value and ignores stale ticks when "all" is chosen', () => {
    const field = createBranchAccessField({ branches, allBranches: false, selectedIds: ['b1'] });
    const radios = field.el.querySelectorAll('input[type="radio"]');
    const all = radios[0];
    all.checked = true;
    click(all);
    expect(field.getValue()).toEqual({ allBranches: true, branchIds: [] });
    expect(field.el.querySelector('.branch-access__list')?.hidden).toBe(true);
  });
});
