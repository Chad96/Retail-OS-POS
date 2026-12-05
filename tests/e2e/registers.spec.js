import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name, { price = 5000, stock = 20, barcode } = {}) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `RG-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
    sellingPriceCents: price,
    costPriceCents: Math.floor(price / 2),
    trackStock: true,
    barcodes: barcode ? [barcode] : [],
  });
  const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
  await asOwner(owner, 'POST', '/v1/stock/adjustments', {
    branchId: branch.id,
    variantId: created.variantId,
    quantity: stock,
    reason: 'stock_in',
  });
  return { ...created, branchId: branch.id };
}

const branchOf = async (owner) => (await asOwner(owner, 'GET', '/v1/branches'))[0];

async function makeRegister(owner, name = 'Till 1') {
  const branch = await branchOf(owner);
  return asOwner(owner, 'POST', '/v1/registers', { branchId: branch.id, name });
}

async function makeCashier(owner, label) {
  const cashier = await provisionUser(label);
  const roles = await asOwner(owner, 'GET', '/v1/roles');
  const invite = await asOwner(owner, 'POST', '/v1/invitations', {
    email: cashier.email,
    roleId: roles.find((r) => r.key === 'cashier').id,
    allBranches: true,
  });
  await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });
  return cashier;
}

async function openCart(page, isMobile) {
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
}

async function scan(page, code) {
  await page.getByLabel('Scan or search products').fill(code);
  await page.getByLabel('Scan or search products').press('Enter');
}

test.describe('registers and shifts', () => {
  test('a manager adds a register, a cashier opens it at the till, sells, and closes with the right count', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('regflow');
    await makeProduct(owner, 'Rooibos tea', { price: 5000, barcode: '7001110000011' });
    await signInViaUi(page, owner);

    // Add a register.
    await page.goto('/registers');
    await expect(page.getByText('No registers at this branch')).toBeVisible();
    // No active register: the "Your register" note must not print the word "null" for a missing button.
    await expect(page.locator('.registers-mine')).toContainText('no registers yet');
    await expect(page.locator('.registers-mine')).not.toContainText('null');
    await page.getByRole('button', { name: 'Add register' }).first().click();
    const add = page.getByRole('dialog', { name: 'Add a register' });
    await add.getByLabel('Name').fill('Till 1');
    await add.getByRole('button', { name: 'Add register' }).click();
    await expect(page.getByRole('cell', { name: 'Till 1', exact: true })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Registers' }).getByText('Closed', { exact: true }),
    ).toBeVisible();

    // The till now asks for the register to be opened first.
    await page.goto('/pos');
    const openDialog = page.getByRole('dialog', { name: 'Open a register' });
    await expect(openDialog).toBeVisible();
    await openDialog.getByLabel('Cash in the drawer to start with').fill('100');
    await openDialog.getByRole('button', { name: 'Open register' }).click();
    await expect(openDialog).toBeHidden();

    // Sell R50.00 in cash.
    await scan(page, '7001110000011');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart).toContainText('Till 1');
    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await page
      .getByRole('dialog', { name: 'Sale complete' })
      .getByRole('button', { name: 'New sale' })
      .click();

    // Close with the right count: R100.00 float + R50.00 sold.
    await page.goto('/registers');
    await expect(page.getByText('Your register')).toBeVisible();
    await page.getByRole('button', { name: 'Close register' }).click();
    const close = page.getByRole('dialog', { name: 'Close register' });
    // The count comes first: it does not say what was expected.
    await expect(close).not.toContainText('Expected');
    await close.getByLabel('Cash counted in the drawer').fill('150');
    await close.getByRole('button', { name: 'Close register' }).click();
    await expect(close).toContainText('Exactly right');
    await expect(close).toContainText('Expected in the drawer');
    await close.getByRole('button', { name: 'Done' }).click();

    // History shows it, and the till needs a register again.
    await expect(
      page.getByRole('row', { name: /Till 1/ }).filter({ hasText: 'Exactly right' }),
    ).toBeVisible();
    await expect(page.getByText('You have no register open')).toBeVisible();
  });

  test('a difference needs a reason, and says whether the drawer was short or over', async ({
    page,
  }) => {
    const owner = await provisionOwner('regvariance');
    const product = await makeProduct(owner, 'Maize meal', { price: 2000 });
    const register = await makeRegister(owner);
    const shift = await asOwner(owner, 'POST', '/v1/shifts', {
      registerId: register.id,
      openingFloatCents: 5000,
    });
    await asOwner(owner, 'POST', '/v1/sales', {
      branchId: product.branchId,
      idempotencyKey: `e2e_${++counter}_${Math.random().toString(36).slice(2)}_${Date.now()}`,
      items: [{ variantId: product.variantId, quantity: 1 }],
      payments: [{ method: 'cash', tenderedCents: 2000 }],
    });
    await signInViaUi(page, owner);
    await page.goto('/registers');

    await page.getByRole('button', { name: 'Close register' }).click();
    const close = page.getByRole('dialog', { name: 'Close register' });
    // The drawer should hold R70.00; the cashier counts R65.00.
    await close.getByLabel('Cash counted in the drawer').fill('65');
    await close.getByRole('button', { name: 'Close register' }).click();
    await expect(close).toContainText('short');
    await close.getByLabel('Why is the count different?').fill('Gave too much change');
    await close.getByRole('button', { name: 'Close register' }).click();
    await expect(close).toContainText(/R\s?5,00 short/);
    await close.getByRole('button', { name: 'Done' }).click();

    const detail = await asOwner(owner, 'GET', `/v1/shifts/${shift.id}`);
    expect(detail).toMatchObject({
      status: 'closed',
      expectedCents: 7000,
      countedCents: 6500,
      varianceCents: -500,
      varianceReason: 'Gave too much change',
    });
  });

  test('a cashier opens a register but is not shown the expected cash until they close', async ({
    page,
  }) => {
    const owner = await provisionOwner('regblind');
    await makeRegister(owner, 'Front counter');
    const cashier = await makeCashier(owner, 'cashierblind');
    await signInViaUi(page, cashier);

    await page.goto('/registers');
    // A cashier cannot add registers.
    await expect(page.getByRole('button', { name: 'Add register' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Open a register' }).click();
    const open = page.getByRole('dialog', { name: 'Open a register' });
    await open.getByLabel('Cash in the drawer to start with').fill('20');
    await open.getByRole('button', { name: 'Open register' }).click();

    await page.getByRole('button', { name: 'See this shift' }).click();
    const detail = page.getByRole('dialog', { name: /Shift on Front counter/ });
    await expect(detail).toContainText('Starting float');
    await expect(detail).not.toContainText('null');
    await expect(detail).toContainText('Starting float');
    await expect(detail).toContainText('appear once you have counted');
    await expect(detail).not.toContainText('Should be in the drawer');
  });

  test('the till will not take a payment until a register is open', async ({ page, isMobile }) => {
    const owner = await provisionOwner('regblock');
    await makeProduct(owner, 'Sugar', { price: 3000, barcode: '7001110000028' });
    await makeRegister(owner);
    await signInViaUi(page, owner);
    await page.goto('/pos');

    // Dismiss the prompt, then try to sell anyway.
    const prompt = page.getByRole('dialog', { name: 'Open a register' });
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Cancel' }).click();
    await scan(page, '7001110000028');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await cart.getByRole('button', { name: /Charge R/ }).click();

    // It asks for the register again, rather than going to payment.
    await expect(page.getByRole('dialog', { name: 'Open a register' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Take payment' })).toHaveCount(0);
  });
});
