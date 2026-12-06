import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `LY-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
    sellingPriceCents: 4999,
    costPriceCents: 2000,
    trackStock: true,
    barcodes: ['6009876543210'],
  });
  const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
  await asOwner(owner, 'POST', '/v1/stock/adjustments', {
    branchId: branch.id,
    variantId: created.variantId,
    quantity: 10,
    reason: 'stock_in',
  });
  return created;
}

async function scanAndOpenCart(page, isMobile) {
  await page.getByLabel('Scan or search products').fill('6009876543210');
  await page.getByLabel('Scan or search products').press('Enter');
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
}

async function pickCustomer(page, cart, search, name) {
  await cart.getByRole('button', { name: 'Add customer' }).click();
  const picker = page.getByRole('dialog', { name: 'Customer' });
  await picker.getByLabel('Find a customer').fill(search);
  await picker.getByRole('button', { name: `Use ${name}` }).click();
}

test.describe('loyalty', () => {
  test('a manager sets it up; a member redeems a reward at the till and earns points', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('loyalty');
    await makeProduct(owner, 'Rooibos Tea');
    const customer = await asOwner(owner, 'POST', '/v1/customers', {
      name: 'Thandi Mokoena',
      phone: '0825550142',
    });
    await signInViaUi(page, owner);

    // Loyalty is off until it is switched on, and the till does not mention it.
    await page.goto('/pos');
    await scanAndOpenCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await pickCustomer(page, cart, '0825550', 'Thandi Mokoena');
    await expect(cart).toContainText('Customer: Thandi Mokoena');
    await expect(cart.getByRole('button', { name: 'Join loyalty' })).toHaveCount(0);

    // Switch it on and add a reward.
    await page.goto('/customers/loyalty');
    await expect(page.getByRole('heading', { name: 'Loyalty programme' })).toBeVisible();
    await page.getByLabel('Loyalty is switched on').check({ force: true });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Loyalty settings saved')).toBeVisible();
    await page.getByRole('button', { name: 'Add reward' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add a reward' });
    await dialog.getByLabel('Name').fill('R10 off');
    await dialog.getByLabel('Points needed').fill('100');
    await dialog.getByLabel('Taken off the sale').fill('10');
    await dialog.getByRole('button', { name: 'Add reward' }).click();
    await expect(page.getByRole('row', { name: /R10 off/ })).toBeVisible();

    // The customer joins (with their consent) on their page, and a manager gives them points.
    await page.goto(`/customers/${customer.id}`);
    await page.getByRole('button', { name: 'Join loyalty' }).click();
    await page
      .getByRole('alertdialog', { name: /Add Thandi Mokoena to loyalty/ })
      .getByRole('button', { name: 'They agreed' })
      .click();
    await expect(page.getByText('0 points')).toBeVisible();
    await page.getByRole('button', { name: 'Adjust points' }).click();
    const adjust = page.getByRole('dialog', { name: /Adjust Thandi Mokoena/ });
    await adjust.getByLabel('Points to add or take off').fill('150');
    await adjust.getByLabel('Reason').fill('Welcome gift');
    await adjust.getByRole('button', { name: 'Adjust points' }).click();
    await expect(page.getByText('150 points')).toBeVisible();
    await expect(page.getByRole('row', { name: /Welcome gift/ })).toBeVisible();

    // At the till: pick the customer, redeem the reward, charge.
    await page.goto('/pos');
    await scanAndOpenCart(page, isMobile);
    const till = page.getByRole('complementary', { name: 'Current sale' });
    await pickCustomer(page, till, '0825550', 'Thandi Mokoena');
    await expect(till).toContainText('150 points');
    await till.getByRole('button', { name: 'Redeem reward' }).click();
    await page
      .getByRole('dialog', { name: 'Redeem a reward' })
      .getByRole('button', { name: 'Redeem R10 off' })
      .click();
    await expect(till).toContainText('Reward: R10 off');
    await expect(till.getByRole('button', { name: /Charge R/ })).toContainText('39,99');
    await till.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();

    // R39.99 incl VAT is R34.77 excl VAT: 34 points earned; 150 - 100 + 34 = 84.
    const done = page.getByRole('dialog', { name: 'Sale complete' });
    await expect(done).toContainText('Points spent on reward');
    await expect(done).toContainText('Points earned');
    await expect(done).toContainText('84');
    await done.getByRole('button', { name: 'Receipt' }).click();
    const receipt = page.getByRole('dialog', { name: /^Receipt / }).getByRole('article');
    await expect(receipt).toContainText('Reward: R10 off');
    await expect(receipt).toContainText('Points earned');
    await expect(receipt).toContainText('84');
    await expect(receipt).not.toContainText('null');
  });

  test('a cashier signs a customer up at the till and the customer earns, but cannot adjust or change loyalty', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('loyalty-cashier');
    await makeProduct(owner, 'Rooibos Tea');
    await asOwner(owner, 'PUT', '/v1/loyalty/settings', { enabled: true, pointsPerRand: 1 });
    const customer = await asOwner(owner, 'POST', '/v1/customers', {
      name: 'Zanele Dlamini',
      phone: '0845550111',
    });
    const cashier = await provisionUser('ly-cashier', { fullName: 'Casey Cashier' });
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
      branchIds: [],
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/pos');
    await scanAndOpenCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await pickCustomer(page, cart, '0845550', 'Zanele Dlamini');
    await cart.getByRole('button', { name: 'Join loyalty' }).click();
    await page
      .getByRole('alertdialog', { name: /Add Zanele Dlamini to loyalty/ })
      .getByRole('button', { name: 'They agreed' })
      .click();
    await expect(cart).toContainText('0 points');
    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    // R49.99 incl VAT is R43.47 excl VAT: 43 points.
    const done = page.getByRole('dialog', { name: 'Sale complete' });
    await expect(done).toContainText('Points earned');
    await expect(done).toContainText('43');
    await done.getByRole('button', { name: 'New sale' }).click();

    // On the customer's page the cashier sees the balance but no manager tools.
    await page.goto(`/customers/${customer.id}`);
    await expect(page.getByText('43 points')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Adjust points' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove from loyalty' })).toHaveCount(0);
    await page.goto('/customers/loyalty');
    await expect(page.getByRole('heading', { name: 'Loyalty programme' })).toHaveCount(0);
  });
});
