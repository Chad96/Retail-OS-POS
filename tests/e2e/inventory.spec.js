import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

/** Creates a tracked product through the API and returns its display name. */
async function makeProduct(owner, name, { cost = 1000, sku } = {}) {
  const taxCategories = await api(owner, 'GET', '/v1/tax-categories', {
    businessId: owner.businessId,
  });
  const standard = taxCategories.find((category) => category.treatment === 'standard');
  const created = await api(owner, 'POST', '/v1/products', {
    businessId: owner.businessId,
    body: {
      name,
      taxCategoryId: standard.id,
      sku: sku ?? name.replace(/\W+/g, '-').toUpperCase().slice(0, 30),
      sellingPriceCents: 2500,
      costPriceCents: cost,
      trackStock: true,
    },
  });
  return { ...created, name };
}

// Branches are listed alphabetically, so find the first one by its code.
const mainBranchId = async (owner) =>
  (await api(owner, 'GET', '/v1/branches', { businessId: owner.businessId })).find(
    (branch) => branch.code === 'MAIN',
  ).id;

test.describe('inventory', () => {
  test('an owner adds stock, is stopped from removing too much, and reverses a mistake', async ({
    page,
  }) => {
    const owner = await provisionOwner('stockowner');
    await makeProduct(owner, 'Rooibos tea', { cost: 1000 });
    await signInViaUi(page, owner);
    await page.goto('/inventory');

    const row = page.getByRole('row', { name: /Rooibos tea/ });
    await expect(row).toContainText('0 each');
    await expect(row).toContainText('Out of stock');

    // Opening stock
    await page.getByRole('button', { name: 'Change stock of Rooibos tea' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change stock' });
    await dialog.getByLabel('Quantity').fill('12');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Stock updated')).toBeVisible();
    await expect(row).toContainText('12 each');
    await expect(row).toContainText('OK');

    // More than is in stock is refused, with the real number in the message.
    await page.getByRole('button', { name: 'Change stock of Rooibos tea' }).click();
    const remove = page.getByRole('dialog', { name: 'Change stock' });
    await remove.getByLabel('What happened?').selectOption('damaged');
    await remove.getByLabel('Quantity').fill('20');
    await expect(remove.getByText(/more than the 12 each in stock/)).toBeVisible();
    await remove.getByRole('button', { name: 'Save' }).click();
    await expect(remove.getByRole('alert')).toContainText('Only 12 in stock');
    await remove.getByLabel('Quantity').fill('2,5');
    await remove.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Stock updated')).toBeVisible();
    await expect(row).toContainText('9,5 each');

    // Ambiguous numbers are refused instead of guessed.
    await page.getByRole('button', { name: 'Change stock of Rooibos tea' }).click();
    const ambiguous = page.getByRole('dialog', { name: 'Change stock' });
    await ambiguous.getByLabel('Quantity').fill('1,500');
    await ambiguous.getByRole('button', { name: 'Save' }).click();
    await expect(ambiguous.getByText(/could be read two ways/)).toBeVisible();
    await ambiguous.getByRole('button', { name: 'Cancel' }).click();

    // The history shows both entries; reversing the removal brings the stock back.
    await page.getByRole('button', { name: 'History of Rooibos tea' }).click();
    const history = page.getByRole('dialog', { name: 'Stock history' });
    await expect(history.getByRole('row', { name: /Damaged/ })).toContainText('2,5');
    await expect(history.getByRole('row', { name: /Opening stock/ })).toBeVisible();
    await history
      .getByRole('row', { name: /Damaged/ })
      .getByRole('button', { name: 'Reverse' })
      .click();
    await page
      .getByRole('alertdialog', { name: 'Reverse this movement?' })
      .getByRole('button', { name: 'Reverse movement' })
      .click();
    await expect(page.getByText('Movement reversed')).toBeVisible();
    await expect(history.getByRole('row', { name: /Reversal/ })).toBeVisible();
    await expect(history.getByText('Reversed', { exact: true })).toBeVisible();
    // The dialog has a corner X and a footer button; use the footer one.
    await history.getByRole('button', { name: 'Close' }).last().click();
    await expect(row).toContainText('12 each');
  });

  test('a correction needs a reason, and reorder levels flag low stock', async ({ page }) => {
    const owner = await provisionOwner('lowstock');
    await makeProduct(owner, 'Dish liquid');
    await signInViaUi(page, owner);
    await page.goto('/inventory');

    await page.getByRole('button', { name: 'Change stock of Dish liquid' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change stock' });
    await dialog.getByLabel('What happened?').selectOption('correction');
    await dialog.getByLabel('Direction').selectOption('1');
    await dialog.getByLabel('Quantity').fill('3');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByText('Say why you are correcting the count.')).toBeVisible();
    await dialog.getByLabel('Note (optional)').fill('Counted the shelf');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Stock updated')).toBeVisible();

    const row = page.getByRole('row', { name: /Dish liquid/ });
    await expect(row).toContainText('3 each');

    await page.getByRole('button', { name: 'Reorder level of Dish liquid' }).click();
    const level = page.getByRole('dialog', { name: 'Reorder level' });
    await level.getByLabel('Reorder level').fill('5');
    await level.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Reorder level saved')).toBeVisible();
    await expect(row).toContainText('Low');

    await page.getByLabel('Show').selectOption('low');
    await expect(page.getByRole('row', { name: /Dish liquid/ })).toBeVisible();
    await expect(page).toHaveURL(/status=low/);
    await expect(page.getByLabel('Stock summary')).toContainText('Low stock');
  });

  test('each branch keeps its own count', async ({ page }) => {
    const owner = await provisionOwner('branches');
    await makeProduct(owner, 'Bath soap');
    const second = await api(owner, 'POST', '/v1/branches', {
      businessId: owner.businessId,
      body: { name: 'Harbour', code: 'HRB' },
    });
    const main = await mainBranchId(owner);
    const item = (
      await api(owner, 'GET', `/v1/stock?branchId=${main}`, { businessId: owner.businessId })
    ).items[0];
    await api(owner, 'POST', '/v1/stock/adjustments', {
      businessId: owner.businessId,
      body: { branchId: main, variantId: item.variantId, quantity: 8, reason: 'stock_in' },
    });

    await signInViaUi(page, owner);
    await page.goto('/inventory');
    // The app opens the first branch alphabetically (Harbour), which has no stock.
    await expect(page.getByText('Showing stock for Harbour.')).toBeVisible();
    await expect(page.getByRole('row', { name: /Bath soap/ })).toContainText('0 each');

    await page.locator('.branch-switcher').click();
    await page.getByRole('menuitemradio', { name: 'Main branch (MAIN)' }).click();
    await expect(page.getByText('Showing stock for Main branch.')).toBeVisible();
    await expect(page.getByRole('row', { name: /Bath soap/ })).toContainText('8 each');

    await page.locator('.branch-switcher').click();
    await page.getByRole('menuitemradio', { name: `${second.name} (HRB)` }).click();
    await expect(page.getByRole('row', { name: /Bath soap/ })).toContainText('0 each');
  });

  test('a cashier can look but not change stock, and never sees costs', async ({ page }) => {
    const owner = await provisionOwner('boss');
    await makeProduct(owner, 'Secret margin item', { cost: 4321 });
    const main = await mainBranchId(owner);
    const item = (
      await api(owner, 'GET', `/v1/stock?branchId=${main}`, { businessId: owner.businessId })
    ).items[0];
    await api(owner, 'POST', '/v1/stock/adjustments', {
      businessId: owner.businessId,
      body: { branchId: main, variantId: item.variantId, quantity: 6, reason: 'stock_in' },
    });

    const cashier = await provisionUser('till');
    const roles = await api(owner, 'GET', '/v1/roles', { businessId: owner.businessId });
    const invite = await api(owner, 'POST', '/v1/invitations', {
      businessId: owner.businessId,
      body: {
        email: cashier.email,
        roleId: roles.find((role) => role.key === 'cashier').id,
        allBranches: true,
      },
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/inventory');
    const row = page.getByRole('row', { name: /Secret margin item/ });
    await expect(row).toContainText('6 each');
    await expect(page.getByRole('columnheader', { name: 'Value' })).toHaveCount(0);
    await expect(page.getByText('Stock value')).toHaveCount(0);
    await expect(page.getByText('43,21')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Change stock of/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Reorder level of/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'History of Secret margin item' }).click();
    const history = page.getByRole('dialog', { name: 'Stock history' });
    await expect(history.getByRole('row', { name: /Stock in/ })).toBeVisible();
    await expect(history.getByRole('button', { name: 'Reverse' })).toHaveCount(0);
  });

  test('the owner sees the stock value, and the page fits a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const owner = await provisionOwner('value');
    await makeProduct(owner, 'A product with a rather long name to test wrapping', { cost: 1000 });
    const main = await mainBranchId(owner);
    const item = (
      await api(owner, 'GET', `/v1/stock?branchId=${main}`, { businessId: owner.businessId })
    ).items[0];
    await api(owner, 'POST', '/v1/stock/adjustments', {
      businessId: owner.businessId,
      body: { branchId: main, variantId: item.variantId, quantity: 4, reason: 'stock_in' },
    });

    await signInViaUi(page, owner);
    await page.goto('/inventory');
    // 4 units at R 10.00 cost.
    await expect(page.getByLabel('Stock summary')).toContainText('40,00');
    await expect(page.getByRole('row', { name: /rather long name/ })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
