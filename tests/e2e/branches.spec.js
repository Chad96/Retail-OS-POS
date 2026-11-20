import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { provisionOwner } from './support/users.js';

test.describe('branches', () => {
  test('an owner adds, edits and deactivates branches', async ({ page }) => {
    const owner = await provisionOwner('retailer');
    await signInViaUi(page, owner);
    await page.goto('/branches');

    await expect(page.getByRole('row', { name: /Main branch/ })).toContainText('MAIN');

    // Add
    await page.getByRole('button', { name: 'Add branch' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a branch' });
    await dialog.getByLabel('Branch name').fill('Second Store');
    await dialog.getByLabel('Code', { exact: true }).fill('sec-01');
    await dialog.getByLabel('Address (optional)').fill('12 High Street');
    await dialog.getByRole('button', { name: 'Add branch' }).click();
    await expect(page.getByText('Branch added')).toBeVisible();
    const second = page.getByRole('row', { name: /Second Store/ });
    await expect(second).toContainText('SEC-01'); // codes are stored upper-case
    await expect(second).toContainText('12 High Street');
    await expect(second).toContainText('Active');

    // Edit: rename and deactivate. The code cannot change.
    await second.getByRole('button', { name: 'Edit Second Store' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit branch' });
    await expect(edit.getByLabel('Code', { exact: true })).toHaveAttribute('readonly', '');
    await edit.getByLabel('Branch name').fill('Second Store (closed)');
    await edit.getByText('Branch is active').click();
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Branch updated')).toBeVisible();
    await expect(page.getByRole('row', { name: /Second Store \(closed\)/ })).toContainText(
      'Inactive',
    );
  });

  test('refuses a duplicate code and invalid input with clear messages', async ({ page }) => {
    const owner = await provisionOwner('dupes');
    await signInViaUi(page, owner);
    await page.goto('/branches');

    await page.getByRole('button', { name: 'Add branch' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a branch' });
    await dialog.getByRole('button', { name: 'Add branch' }).click();
    await expect(dialog.getByText('Enter a branch name.')).toBeVisible();
    await expect(dialog.getByText('Enter a short branch code.')).toBeVisible();

    await dialog.getByLabel('Branch name').fill('Clone');
    await dialog.getByLabel('Code', { exact: true }).fill('main'); // taken (case-insensitive)
    await dialog.getByRole('button', { name: 'Add branch' }).click();
    await expect(dialog.getByText('Another branch already uses this code.')).toBeVisible();
    await expect(dialog).toBeVisible();
  });

  test('the last active branch cannot be deactivated', async ({ page }) => {
    const owner = await provisionOwner('lastbranch');
    await signInViaUi(page, owner);
    await page.goto('/branches');

    await page.getByRole('button', { name: 'Edit Main branch' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit branch' });
    await edit.getByText('Branch is active').click();
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit.getByRole('alert')).toContainText('at least one active branch');
  });

  test('the branch switcher lists the branches and remembers the choice', async ({ page }) => {
    const owner = await provisionOwner('switcher');
    await signInViaUi(page, owner);
    await page.goto('/branches');

    await page.getByRole('button', { name: 'Add branch' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a branch' });
    await dialog.getByLabel('Branch name').fill('Harbour');
    await dialog.getByLabel('Code', { exact: true }).fill('HRB');
    await dialog.getByRole('button', { name: 'Add branch' }).click();
    await expect(page.getByRole('row', { name: /Harbour/ })).toBeVisible();

    const switcher = page.locator('.branch-switcher');
    await expect(switcher).toBeVisible();
    await switcher.click();
    await expect(page.getByRole('menuitemradio', { name: 'Main branch (MAIN)' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.getByRole('menuitemradio', { name: 'Harbour (HRB)' }).click();

    // The choice survives a reload.
    await page.reload();
    await page.locator('.branch-switcher').click();
    await expect(page.getByRole('menuitemradio', { name: 'Harbour (HRB)' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });
});
