import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  return asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `RC-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
    sellingPriceCents: 9000,
    costPriceCents: 4500,
    trackStock: true,
  });
}

/** An approved order for `quantity` of a new product at 40.00 each. */
async function approvedOrder(owner, name, quantity) {
  const product = await makeProduct(owner, name);
  const supplier = await asOwner(owner, 'POST', '/v1/suppliers', { name: `Supplier ${name}` });
  const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
  const created = await asOwner(owner, 'POST', '/v1/purchase-orders', {
    supplierId: supplier.id,
    branchId: branch.id,
    lines: [{ variantId: product.variantId, quantity, unitCostCents: 4000 }],
  });
  const sent = await asOwner(owner, 'POST', `/v1/purchase-orders/${created.id}/submit`, {
    version: created.version,
  });
  return { order: sent, product };
}

test.describe('receiving goods', () => {
  test('counting does not move stock; confirming does, updates the cost and keeps history', async ({
    page,
  }) => {
    const owner = await provisionOwner('receiving');
    const { order, product } = await approvedOrder(owner, 'Rooibos Tea', 10);
    await signInViaUi(page, owner);
    await page.goto(`/purchases/${order.id}`);

    await page.getByRole('link', { name: 'Receive goods' }).click();
    await page.getByLabel('Quantity received of Rooibos Tea').fill('6');
    await page.getByLabel('Supplier invoice number (optional)').fill('INV-77');
    await page.getByRole('button', { name: 'Save count' }).click();
    await expect(page.getByText('Count saved')).toBeVisible();

    // Nothing is in stock yet.
    const stockOf = async () => {
      const list = await asOwner(owner, 'GET', `/v1/stock?branchId=${order.branch.id}`);
      return list.items.find((i) => i.variantId === product.variantId)?.quantity ?? 0;
    };
    expect(await stockOf()).toBe(0);

    await page.getByRole('button', { name: 'Confirm and put into stock' }).click();
    await expect(page).toHaveURL(new RegExp(`/purchases/${order.id}$`));
    await expect(page.getByText('Part received').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Goods received' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'GRN-000001' })).toBeVisible();
    await expect(page.locator('main')).not.toContainText('null');
    expect(await stockOf()).toBe(6);

    // The cost price followed the delivery, and the history says why.
    const history = await asOwner(owner, 'GET', `/v1/variants/${product.variantId}/cost-history`);
    expect(history.items[0].newCostCents).toBe(4000);
    expect(history.items[0].source).toBe('purchase');

    // The rest will not arrive: close the order short.
    await page.getByRole('button', { name: 'Close order short' }).click();
    const dialog = page.getByRole('dialog', { name: /Close .* short/ });
    await dialog.getByLabel('Why will the rest not arrive?').fill('Supplier out of stock');
    await dialog.getByRole('button', { name: 'Close order' }).click();
    await expect(page.getByText('Closed short').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Receive goods' })).toHaveCount(0);
  });

  test('refuses more than is still to come, and the product shows its cost history', async ({
    page,
  }) => {
    const owner = await provisionOwner('receiving-over');
    const { order, product } = await approvedOrder(owner, 'Honey', 4);
    await signInViaUi(page, owner);
    await page.goto(`/purchases/${order.id}/receive`);

    await page.getByLabel('Quantity received of Honey').fill('5');
    await page.getByRole('button', { name: 'Save count' }).click();
    await expect(page.getByText('Only 4 of Honey can still be received.')).toBeVisible();

    await page.getByLabel('Quantity received of Honey').fill('4');
    await page.getByRole('button', { name: 'Confirm and put into stock' }).click();
    await expect(page).toHaveURL(new RegExp(`/purchases/${order.id}$`));
    await expect(page.getByText('Received', { exact: true }).first()).toBeVisible();

    await page.goto(`/products/${product.productId}`);
    await page.getByRole('button', { name: /Cost history for/ }).click();
    const dialog = page.getByRole('dialog', { name: /Cost history: / });
    await expect(dialog).toContainText('Delivery (GRN-000001)');
    await expect(dialog).toContainText('Supplier Honey');
    await expect(dialog).not.toContainText('null');
  });
});
