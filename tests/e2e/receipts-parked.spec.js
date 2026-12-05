import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name, { price = 4999, stock, barcode } = {}) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `E2E-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 14)}`,
    sellingPriceCents: price,
    costPriceCents: Math.floor(price / 2),
    trackStock: true,
    barcodes: barcode ? [barcode] : [],
  });
  if (stock) {
    const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
    await asOwner(owner, 'POST', '/v1/stock/adjustments', {
      branchId: branch.id,
      variantId: created.variantId,
      quantity: stock,
      reason: 'stock_in',
    });
  }
  return created;
}

/** On a phone the sale is a sheet; open it so the cart can be used. */
async function openCart(page, isMobile) {
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
}

/** After parking or picking up on a phone the sheet closes; open it again to look at the cart. */
async function reopenCart(page, isMobile) {
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
}

const search = (page) => page.getByLabel('Scan or search products');

async function scan(page, code) {
  await search(page).fill(code);
  await search(page).press('Enter');
}

test.describe('receipts and sales history', () => {
  test('shows the receipt after a sale, finds the sale in the history and reopens its receipt', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('receipt');
    await makeProduct(owner, 'Rooibos tea', { stock: 10, barcode: '6001230000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6001230000011');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();

    const done = page.getByRole('dialog', { name: 'Sale complete' });
    const invoice = (await done.textContent())?.match(/INV-\d{6}/)?.[0];
    expect(invoice).toBeTruthy();

    // The receipt comes from the server's record of the sale.
    await done.getByRole('button', { name: 'Receipt' }).click();
    const receiptDialog = page.getByRole('dialog', { name: `Receipt ${invoice}` });
    const slip = receiptDialog.getByRole('article');
    // A sale with no refunds has no refund list; it must not print the word "null" instead.
    await expect(slip).toBeVisible();
    await expect(receiptDialog).not.toContainText('null');
    await expect(slip).toContainText('Rooibos tea');
    await expect(slip).toContainText(invoice);
    await expect(slip).toContainText('VAT included');
    await expect(slip).toContainText('Cash');
    await expect(receiptDialog.getByRole('button', { name: 'Print receipt' })).toBeVisible();

    // The paper size changes the slip's width and is remembered.
    await receiptDialog.getByLabel('Paper').selectOption('58mm');
    await expect(slip).toHaveClass(/receipt--58mm/);
    await receiptDialog.getByRole('button', { name: 'Close' }).last().click();
    await done.getByRole('button', { name: 'New sale' }).click();

    // The history lists it, and the receipt can be reopened from there.
    await page.goto('/sales');
    await expect(page.getByRole('heading', { name: 'Sales', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: invoice })).toBeVisible();
    await page.getByRole('button', { name: invoice }).click();
    await expect(
      page.getByRole('dialog', { name: `Receipt ${invoice}` }).getByRole('article'),
    ).toContainText('Rooibos tea');
  });

  test('finds a sale by invoice number and says so when nothing matches', async ({ page }) => {
    const owner = await provisionOwner('history');
    await signInViaUi(page, owner);
    await page.goto('/sales');
    await expect(page.getByText('No sales yet')).toBeVisible();

    await page.getByLabel('Find a sale').fill('INV-999999');
    await expect(page.getByText('No sales match')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByText('No sales yet')).toBeVisible();
  });
});

test.describe('parked sales', () => {
  test('parks a sale without charging, then picks it up at the current price', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('parked');
    const { variantId } = await makeProduct(owner, 'Maize meal', {
      price: 6000,
      stock: 5,
      barcode: '6001230000028',
    });
    const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6001230000028');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart.getByText('Maize meal')).toBeVisible();

    await cart.getByRole('button', { name: 'Park sale' }).click();
    const parkDialog = page.getByRole('dialog', { name: 'Park this sale' });
    await parkDialog.getByLabel('Name (optional)').fill('Lady in the blue coat');
    await parkDialog.getByRole('button', { name: 'Park sale' }).click();

    // The till is empty again, and nothing was sold or taken out of stock.
    await reopenCart(page, isMobile);
    await expect(cart.getByText('Cart is empty')).toBeVisible();
    await expect(cart.getByRole('button', { name: /Parked sales \(1\)/ })).toBeVisible();
    const sales = await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}`);
    expect(sales.total).toBe(0);
    const stock = await asOwner(owner, 'GET', `/v1/stock?branchId=${branch.id}`);
    expect(stock.items.find((i) => i.variantId === variantId).quantity).toBe(5);

    // The price changes while the sale is parked.
    await asOwner(owner, 'PATCH', `/v1/variants/${variantId}`, { sellingPriceCents: 7000 });

    await cart.getByRole('button', { name: /Parked sales/ }).click();
    const list = page.getByRole('dialog', { name: 'Parked sales' });
    await expect(list).toContainText('Lady in the blue coat');
    // With an empty basket there is no "finish the current sale" note, and no stray "null".
    await expect(list).not.toContainText('null');
    await expect(list).not.toContainText('Finish or park the current sale');
    await expect(list).toContainText('1 x Maize meal');
    await list.getByRole('button', { name: 'Pick up' }).click();

    // It is back in the basket at TODAY's price, and gone from the list.
    await reopenCart(page, isMobile);
    await expect(cart.getByText('Maize meal')).toBeVisible();
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('70,00');
    await expect(cart.getByRole('button', { name: 'Parked sales' })).toBeVisible();

    // And it can be sold as normal.
    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByRole('dialog', { name: 'Sale complete' })).toContainText(/INV-\d{6}/);
  });

  test('will not pick up a sale while another is in progress, and can discard one', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('parkedguard');
    await makeProduct(owner, 'Sugar', { stock: 5, barcode: '6001230000035' });
    await makeProduct(owner, 'Salt', { stock: 5, barcode: '6001230000042' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6001230000035');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await cart.getByRole('button', { name: 'Park sale' }).click();
    await page
      .getByRole('dialog', { name: 'Park this sale' })
      .getByRole('button', { name: 'Park sale' })
      .click();
    await reopenCart(page, isMobile);
    await expect(cart.getByText('Cart is empty')).toBeVisible();

    // Start another sale, then look at what is parked.
    if (isMobile) await page.getByRole('button', { name: 'Keep selling' }).click();
    await scan(page, '6001230000042');
    await openCart(page, isMobile);
    // The scan looks the item up first; open the list only once it is really in the sale.
    await expect(cart.getByText('Salt', { exact: true })).toBeVisible();
    await cart.getByRole('button', { name: /Parked sales/ }).click();
    const list = page.getByRole('dialog', { name: 'Parked sales' });
    await expect(list).toContainText('Finish or park the current sale');
    await expect(list.getByRole('button', { name: 'Pick up' })).toBeDisabled();

    // A parked sale can be thrown away, after confirming.
    await list.getByRole('button', { name: /^Discard/ }).click();
    await page
      .getByRole('alertdialog', { name: 'Discard this parked sale?' })
      .getByRole('button', { name: 'Discard' })
      .click();
    await expect(list.getByText('Nothing parked')).toBeVisible();
  });
});
