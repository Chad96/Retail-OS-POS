import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

/** Fills the "New product" dialog and submits it. */
async function createProductViaUi(page, { name, sku, price, cost, barcode }) {
  await page.getByRole('button', { name: 'New product' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New product' });
  await dialog.getByLabel('Product name').fill(name);
  await dialog.getByLabel('SKU').fill(sku);
  await dialog.getByLabel('Selling price (including VAT)').fill(price);
  if (cost) await dialog.getByLabel('Cost price').fill(cost);
  if (barcode) await dialog.getByLabel('Barcode (optional)').fill(barcode);
  await dialog.getByRole('button', { name: 'Create product' }).click();
  return dialog;
}

test.describe('catalogue', () => {
  test('an owner creates a product, finds it by barcode and changes its price', async ({
    page,
  }) => {
    const owner = await provisionOwner('catalogue');
    await signInViaUi(page, owner);
    await page.goto('/products');

    await expect(page.getByText('No products yet')).toBeVisible();

    await createProductViaUi(page, {
      name: 'Rooibos tea 80s',
      sku: 'TEA-80',
      price: '49,99',
      cost: '30.00',
      barcode: '6001234567890',
    });

    // Lands on the new product's page with the VAT worked out by the server.
    await expect(page.getByRole('heading', { level: 1, name: 'Rooibos tea 80s' })).toBeVisible();
    const variantRow = page.getByRole('row', { name: /TEA-80/ });
    await expect(variantRow).toContainText('6001234567890');
    await expect(variantRow).toContainText('49,99');
    // 15% VAT inside R 49.99 is R 6.52.
    await expect(variantRow).toContainText('6,52');

    // Back in the list, search by barcode.
    await page.getByRole('link', { name: 'All products' }).click();
    await page.getByLabel('Search products').fill('6001234567');
    await expect(page.getByRole('row', { name: /Rooibos tea 80s/ })).toBeVisible();
    await expect(page).toHaveURL(/q=6001234567/);

    await page.getByLabel('Search products').fill('does-not-exist');
    await expect(page.getByText('No products match')).toBeVisible();

    // Edit the price.
    await page.getByLabel('Search products').fill('tea');
    await page.getByRole('link', { name: 'Rooibos tea 80s' }).click();
    await page.getByRole('button', { name: 'Edit TEA-80' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit variant' });
    await edit.getByLabel('Selling price (including VAT)').fill('55.00');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Variant updated')).toBeVisible();
    await expect(page.getByRole('row', { name: /TEA-80/ })).toContainText('55,00');
  });

  test('refuses a duplicate SKU and barcode on the right field', async ({ page }) => {
    const owner = await provisionOwner('dupes');
    await api(owner, 'POST', '/v1/products', {
      businessId: owner.businessId,
      body: await productBody(owner, { name: 'First', sku: 'DUP-1', barcodes: ['111222333'] }),
    });
    await signInViaUi(page, owner);
    await page.goto('/products');

    const dialog = await createProductViaUi(page, {
      name: 'Second',
      sku: 'dup-1',
      price: '10.00',
    });
    await expect(dialog.getByText(/sku/i).first()).toBeVisible();
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('SKU').fill('DUP-2');
    await dialog.getByLabel('Barcode (optional)').fill('111222333');
    await dialog.getByRole('button', { name: 'Create product' }).click();
    await expect(dialog.getByText(/barcode/i).first()).toBeVisible();
  });

  test('validates input before sending it', async ({ page }) => {
    const owner = await provisionOwner('validate');
    await signInViaUi(page, owner);
    await page.goto('/products');

    await page.getByRole('button', { name: 'New product' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New product' });
    await dialog.getByLabel('Selling price (including VAT)').fill('12,500');
    await dialog.getByRole('button', { name: 'Create product' }).click();
    await expect(dialog.getByText('Enter a product name.')).toBeVisible();
    await expect(dialog).toBeVisible();
  });

  test('categories can be added, renamed and archived', async ({ page }) => {
    const owner = await provisionOwner('categories');
    await signInViaUi(page, owner);
    await page.goto('/products');

    await page.getByRole('button', { name: 'Categories' }).click();
    const dialog = page.getByRole('dialog', { name: 'Categories' });
    await dialog.getByLabel('New category').fill('Drinks');
    await dialog.getByRole('button', { name: 'Add category' }).click();
    await expect(dialog.getByText('Drinks', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: 'Rename Drinks' }).click();
    await dialog.getByLabel('Rename Drinks').fill('Cold drinks');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByText('Cold drinks', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: 'Archive Cold drinks' }).click();
    await expect(dialog.getByText('Cold drinks', { exact: true })).toHaveCount(0);
  });

  test('a cashier can browse products but never sees cost prices or edit controls', async ({
    page,
  }) => {
    const owner = await provisionOwner('boss');
    await api(owner, 'POST', '/v1/products', {
      businessId: owner.businessId,
      body: await productBody(owner, {
        name: 'Secret margin item',
        sku: 'SEC-1',
        costPriceCents: 1234,
      }),
    });

    const cashier = await provisionUser('till');
    const roles = await api(owner, 'GET', '/v1/roles', { businessId: owner.businessId });
    const cashierRole = roles.find((role) => role.key === 'cashier');
    const invite = await api(owner, 'POST', '/v1/invitations', {
      businessId: owner.businessId,
      body: { email: cashier.email, roleId: cashierRole.id, allBranches: true },
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/products');
    await expect(page.getByRole('row', { name: /Secret margin item/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New product' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Categories' })).toHaveCount(0);

    await page.getByRole('link', { name: 'Secret margin item' }).click();
    await expect(page.getByRole('row', { name: /SEC-1/ })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Cost' })).toHaveCount(0);
    await expect(page.getByText('12,34')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit product' })).toHaveCount(0);
  });

  test('the VAT settings show the default rate and add a new dated rate', async ({ page }) => {
    const owner = await provisionOwner('vat');
    await signInViaUi(page, owner);
    await page.goto('/settings?tab=vat');

    await expect(page.getByText('Please confirm the rates below with SARS')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Standard rate' })).toBeVisible();
    await expect(page.getByText('15% today')).toBeVisible();

    await page
      .getByRole('button', { name: /Change .* rate/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog', { name: /Change .* rate/ });
    await dialog.getByLabel('New rate (%)').fill('abc');
    await dialog.getByRole('button', { name: 'Add rate' }).click();
    await expect(dialog.getByText(/Enter a rate/)).toBeVisible();
  });

  test('the product list does not scroll sideways on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const owner = await provisionOwner('phone');
    await api(owner, 'POST', '/v1/products', {
      businessId: owner.businessId,
      body: await productBody(owner, {
        name: 'A product with a rather long name to test wrapping',
        sku: 'LONG-1',
      }),
    });
    await signInViaUi(page, owner);
    await page.goto('/products');
    await expect(page.getByRole('row', { name: /rather long name/ })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

/** A valid create-product body using the business's standard VAT category. */
async function productBody(owner, overrides = {}) {
  const taxCategories = await api(owner, 'GET', '/v1/tax-categories', {
    businessId: owner.businessId,
  });
  const standard = taxCategories.find((category) => category.treatment === 'standard');
  return {
    name: 'Test product',
    taxCategoryId: standard.id,
    unit: 'each',
    trackStock: true,
    sku: 'TEST-1',
    sellingPriceCents: 1000,
    barcodes: [],
    ...overrides,
  };
}
