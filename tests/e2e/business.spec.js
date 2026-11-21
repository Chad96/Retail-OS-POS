import { expect, test } from '@playwright/test';
import { openAccountMenu, signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

test.describe('business details', () => {
  test('an owner edits the business and the change sticks', async ({ page }) => {
    const owner = await provisionOwner('editor');
    await signInViaUi(page, owner);
    await page.goto('/settings?tab=business');

    await expect(page.getByLabel('Business name')).toHaveValue(owner.businessName);
    await expect(page.getByLabel('Currency')).toHaveValue('ZAR');
    await expect(page.getByLabel('Time zone')).toHaveValue('Africa/Johannesburg');

    await page.getByLabel('Business name').fill('Renamed Traders');
    await page.getByLabel('VAT number').fill('4123456789');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Business details saved')).toBeVisible();

    await page.reload();
    await expect(page.getByLabel('Business name')).toHaveValue('Renamed Traders');
    await expect(page.getByLabel('VAT number')).toHaveValue('4123456789');

    // The new name shows up in the account menu too.
    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText('Owner at Renamed Traders');
  });

  test('validates before saving', async ({ page }) => {
    const owner = await provisionOwner('validator');
    await signInViaUi(page, owner);
    await page.goto('/settings?tab=business');

    await page.getByLabel('Business name').fill('');
    await page.getByLabel('VAT number').fill('123');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Enter your business name.')).toBeVisible();
    await expect(page.getByText(/VAT number is 4-20 characters/)).toBeVisible();
  });

  test('staff without permission see the details read-only', async ({ page }) => {
    const owner = await provisionOwner('boss');
    const cashier = await provisionUser('till');

    const roles = await api(owner, 'GET', '/v1/roles', { businessId: owner.businessId });
    const cashierRole = roles.find((role) => role.key === 'cashier');
    const invite = await api(owner, 'POST', '/v1/invitations', {
      businessId: owner.businessId,
      body: { email: cashier.email, roleId: cashierRole.id, allBranches: true },
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/settings?tab=business');
    await expect(page.getByLabel('Business name')).toHaveValue(owner.businessName);
    await expect(page.getByLabel('Business name')).toHaveAttribute('readonly', '');
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  });
});

test.describe('belonging to several businesses', () => {
  test('lets a person switch between businesses', async ({ page }) => {
    const owner = await provisionOwner('multi', { businessName: 'First Shop' });
    await api(owner, 'POST', '/v1/businesses', {
      body: { name: 'Second Shop', branchName: 'Only branch', branchCode: 'ONE' },
    });

    await signInViaUi(page, owner);
    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText('Switch business');
    await page.getByRole('menuitemradio', { name: 'Second Shop' }).click();

    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText('Owner at Second Shop');
    await page.keyboard.press('Escape');

    // The choice is remembered.
    await page.reload();
    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText('Owner at Second Shop');
  });

  test('adds another business from the account menu', async ({ page }) => {
    const owner = await provisionOwner('expander');
    await signInViaUi(page, owner);
    await openAccountMenu(page);
    await page.getByRole('menuitem', { name: 'Add another business' }).click();
    await expect(page).toHaveURL('/onboarding?new=1');

    await page.getByLabel('Business name').fill('Expansion Store');
    await page.getByRole('button', { name: 'Create business' }).click();
    await expect(page).toHaveURL('/');
    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText('Owner at Expansion Store');
  });
});
