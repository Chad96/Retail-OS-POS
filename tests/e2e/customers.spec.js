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
    sku: `CU-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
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

async function openCart(page, isMobile) {
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
}

/** Rings up the scanned item for cash, with whichever customer the sale has. */
async function sellScanned(page, isMobile) {
  await page.getByLabel('Scan or search products').fill('6009876543210');
  await page.getByLabel('Scan or search products').press('Enter');
  await openCart(page, isMobile);
}

test.describe('customers', () => {
  test('a customer is optional, goes on a sale, shows on its receipt and builds a history', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('customers');
    await makeProduct(owner, 'Rooibos Tea');
    await signInViaUi(page, owner);

    // Add a customer from the Customers screen.
    await page.goto('/customers');
    await expect(page.getByText('No customers yet')).toBeVisible();
    await page.getByRole('button', { name: 'Add customer' }).first().click();
    const add = page.getByRole('dialog', { name: 'Add a customer' });
    await add.getByLabel('Name').fill('Thandi Mokoena');
    await add.getByLabel('Phone').fill('082 555 0142');
    await add.getByLabel('Email').fill('thandi@example.com');
    await add.getByRole('button', { name: 'Add customer' }).click();
    await expect(page.getByRole('heading', { name: 'Thandi Mokoena' })).toBeVisible();
    await expect(page.getByText('0825550142').first()).toBeVisible();
    await expect(page.getByText('thandi@example.com')).toBeVisible();
    await expect(page.getByText('Not agreed')).toBeVisible();

    // A walk-in sale needs no customer.
    await page.goto('/pos');
    await sellScanned(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart).toContainText('Walk-in customer');

    // Add the customer to the sale and complete it.
    await cart.getByRole('button', { name: 'Add customer' }).click();
    const picker = page.getByRole('dialog', { name: 'Customer' });
    await picker.getByLabel('Find a customer').fill('0825550');
    await picker.getByRole('button', { name: 'Use Thandi Mokoena' }).click();
    await expect(cart).toContainText('Customer: Thandi Mokoena');
    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    const done = page.getByRole('dialog', { name: 'Sale complete' });
    await done.getByRole('button', { name: 'Receipt' }).click();
    const receipt = page.getByRole('dialog', { name: /^Receipt / });
    await expect(receipt.getByRole('article')).toContainText('Customer');
    await expect(receipt.getByRole('article')).toContainText('Thandi Mokoena');
    await expect(receipt).not.toContainText('null');
    await page.keyboard.press('Escape');

    // The customer's page shows the visit and what they spent.
    await page.goto('/customers');
    await page.getByRole('link', { name: 'Thandi Mokoena' }).click();
    await expect(page.getByRole('heading', { name: 'Spend' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Spend' })).toContainText('49,99');
    await expect(page.getByRole('row', { name: /INV-\d{6}/ })).toBeVisible();

    // Anonymise: the personal details go, the sale stays.
    await page.getByRole('button', { name: 'Anonymise' }).click();
    await page
      .getByRole('alertdialog', { name: /Anonymise Thandi Mokoena/ })
      .getByRole('button', { name: 'Anonymise' })
      .click();
    await expect(page.getByRole('heading', { name: 'Anonymised customer' })).toBeVisible();
    await expect(page.locator('main')).not.toContainText('thandi@example.com');
    await expect(page.getByRole('row', { name: /INV-\d{6}/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('null');
  });

  test('a cashier can find and add a customer, but never sees private details', async ({
    page,
  }) => {
    const owner = await provisionOwner('customers-cashier');
    const cashier = await provisionUser('cu-cashier', { fullName: 'Casey Cashier' });
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
      branchIds: [],
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });
    const secret = await asOwner(owner, 'POST', '/v1/customers', {
      name: 'Private Pieter',
      phone: '0825550199',
      email: 'pieter-private@example.com',
      notes: 'Allergic to nuts',
    });

    await signInViaUi(page, cashier);
    await page.goto('/customers');
    await page.getByLabel('Search customers').fill('Pieter');
    await page.getByRole('link', { name: 'Private Pieter' }).click();
    await expect(page.getByRole('heading', { name: 'Private Pieter' })).toBeVisible();
    await expect(page.getByText('only visible to an owner or manager')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('pieter-private@example.com');
    await expect(page.locator('main')).not.toContainText('Allergic');
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Anonymise' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Purchases' })).toHaveCount(0);

    // They can add someone with just a name.
    await page.goto('/customers');
    await page.getByRole('button', { name: 'Add customer' }).first().click();
    const add = page.getByRole('dialog', { name: 'Add a customer' });
    await expect(add.getByLabel('Email')).toHaveCount(0);
    await add.getByLabel('Name').fill('Walk-in Wendy');
    await add.getByRole('button', { name: 'Add customer' }).click();
    await expect(page.getByRole('heading', { name: 'Walk-in Wendy' })).toBeVisible();
    expect(secret.id).toBeTruthy();
  });
});
