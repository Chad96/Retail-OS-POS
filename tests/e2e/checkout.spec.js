import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

/** A product with one variant, optionally with a barcode and starting stock. */
async function makeProduct(
  owner,
  name,
  { price = 4999, tax = 'standard', stock, barcode, trackStock = true } = {},
) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === tax);
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `E2E-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 14)}`,
    sellingPriceCents: price,
    costPriceCents: Math.floor(price / 2),
    trackStock,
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

const branchOf = async (owner) => (await asOwner(owner, 'GET', '/v1/branches'))[0];

const salesOf = async (owner) => {
  const branch = await branchOf(owner);
  return (await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}&pageSize=100`)).items;
};

/** On a phone the sale is a sheet; open it so the cart and Charge button can be used. */
async function openCart(page, isMobile) {
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
}

const search = (page) => page.getByLabel('Scan or search products');

/** Types a barcode into the scan box and presses Enter, as a keyboard-wedge scanner does. */
async function scan(page, code) {
  await search(page).fill(code);
  await search(page).press('Enter');
}

test.describe('checkout', () => {
  test('scans an item, takes exact cash, and the sale is recorded with its stock', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('cashsale');
    const { variantId } = await makeProduct(owner, 'Rooibos tea', {
      stock: 10,
      barcode: '6001234567890',
    });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6001234567890');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart.getByText('Rooibos tea')).toBeVisible();
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('49,99');
    // VAT included in R49.99 at 15% is R6.52.
    await expect(cart).toContainText('6,52');

    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    // All cash: R49.99 is taken as R50.00.
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await expect(pay).toContainText('Cash rounding');
    await expect(pay).toContainText('Amount due');
    await pay.getByRole('button', { name: 'Complete sale' }).click();

    const done = page.getByRole('dialog', { name: 'Sale complete' });
    await expect(done).toContainText(/INV-\d{6}/);
    await expect(done).toContainText('Paid in full. No change.');
    await done.getByRole('button', { name: 'New sale' }).click();

    // The server recorded exactly one sale at its own prices, and took the stock.
    const [sale] = await salesOf(owner);
    expect(sale).toMatchObject({ totalCents: 4999, amountDueCents: 5000, vatCents: 652 });
    const branch = await branchOf(owner);
    const stock = await asOwner(owner, 'GET', `/v1/stock?branchId=${branch.id}`);
    expect(stock.items.find((i) => i.variantId === variantId).quantity).toBe(9);

    // A fresh, empty sale is ready, with the scan box focused for the next customer.
    await expect(search(page)).toBeFocused();
    if (isMobile) await expect(page.getByRole('button', { name: /View sale$/ })).toBeVisible();
  });

  test('shows the change to give back when more cash is handed over', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('change');
    await makeProduct(owner, 'Dish liquid', { price: 3500, stock: 5, barcode: '6009990000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6009990000011');
    await openCart(page, isMobile);
    await page.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByLabel('Cash handed over').fill('100');
    await expect(pay).toContainText('Change to give');
    await expect(pay).toContainText('65,00');
    await pay.getByRole('button', { name: 'Complete sale' }).click();

    const done = page.getByRole('dialog', { name: 'Sale complete' });
    await expect(done).toContainText('Give change');
    await expect(done).toContainText('65,00');
  });

  test('will not complete a payment that falls short, and says by how much', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('short');
    await makeProduct(owner, 'Bath soap', { price: 5000, stock: 5, barcode: '6007770000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6007770000011');
    await openCart(page, isMobile);
    await page.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await expect(pay.getByRole('button', { name: 'Complete sale' })).toBeDisabled();
    await pay.getByLabel('Cash handed over').fill('30');
    await expect(pay).toContainText('Short by');
    await expect(pay).toContainText('20,00');
    await expect(pay.getByRole('button', { name: 'Complete sale' })).toBeDisabled();
    await pay.getByLabel('Cash handed over').fill('50');
    await expect(pay.getByRole('button', { name: 'Complete sale' })).toBeEnabled();
  });

  test("takes a card payment only with the machine's approval reference", async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('card');
    await makeProduct(owner, 'Pen box', { price: 4599, stock: 5, barcode: '6005550000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6005550000011');
    await openCart(page, isMobile);
    await page.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: 'Whole amount on card' }).click();
    await expect(pay).toContainText('Enter the approval reference');
    await expect(pay.getByRole('button', { name: 'Complete sale' })).toBeDisabled();
    await pay.getByLabel('Card approval reference').fill('AUTH-778899');
    // Card payments are never rounded: R45.99 stays R45.99.
    await expect(pay).not.toContainText('Cash rounding');
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByRole('dialog', { name: 'Sale complete' })).toContainText('Paid in full');

    const [sale] = await salesOf(owner);
    const detail = await asOwner(owner, 'GET', `/v1/sales/${sale.id}`);
    expect(detail.amountDueCents).toBe(4599);
    expect(detail.payments).toEqual([
      {
        method: 'card',
        amountCents: 4599,
        tenderedCents: null,
        changeCents: null,
        reference: 'AUTH-778899',
      },
    ]);
  });

  test('splits a payment between card and cash', async ({ page, isMobile }) => {
    const owner = await provisionOwner('split');
    await makeProduct(owner, 'Notebook', { price: 6000, stock: 5, barcode: '6004440000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6004440000011');
    await openCart(page, isMobile);
    await page.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByLabel('Card amount').fill('25');
    await pay.getByLabel('Card approval reference').fill('SLIP-42');
    await pay.getByLabel('Cash handed over').fill('50');
    await expect(pay).toContainText('Change to give');
    await expect(pay).toContainText('15,00'); // R35.00 cash due from R50.00
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByRole('dialog', { name: 'Sale complete' })).toContainText('15,00');

    const [sale] = await salesOf(owner);
    const detail = await asOwner(owner, 'GET', `/v1/sales/${sale.id}`);
    expect(detail.payments.map((p) => [p.method, p.amountCents]).sort()).toEqual([
      ['card', 2500],
      ['cash', 3500],
    ]);
  });
});

test.describe('building the sale', () => {
  test('adds from the product grid, changes quantities and removes items', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('basket');
    await makeProduct(owner, 'Maize meal', { price: 6999, tax: 'zero_rated', stock: 9 });
    await makeProduct(owner, 'Eggs tray', { price: 8999, stock: 9 });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await page.getByRole('button', { name: /^Add Maize meal/ }).click();
    await page.getByRole('button', { name: /^Add Eggs tray/ }).click();
    await page.getByRole('button', { name: /^Add Eggs tray/ }).click();
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart.getByLabel('Quantity of Eggs tray')).toHaveValue('2');
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('249,97'); // 69.99 + 2 x 89.99

    await cart.getByRole('button', { name: 'More Maize meal' }).click();
    await expect(cart.getByLabel('Quantity of Maize meal')).toHaveValue('2');
    await cart.getByLabel('Quantity of Eggs tray').fill('3');
    await cart.getByLabel('Quantity of Eggs tray').press('Enter');
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('409,95'); // 2 x 69.99 + 3 x 89.99
    // VAT only on the standard-rated item: R269.97 x 15/115 = R35.21
    await expect(cart).toContainText('35,21');

    await cart.getByRole('button', { name: 'Fewer Maize meal' }).click();
    await cart.getByRole('button', { name: 'Fewer Maize meal' }).click();
    await expect(cart.getByLabel('Quantity of Maize meal')).toHaveCount(0); // gone at zero
    await cart.getByRole('button', { name: 'Remove Eggs tray' }).click();
    await expect(cart.getByText('Cart is empty')).toBeVisible();
    await expect(cart.getByRole('button', { name: /Charge R/ })).toBeDisabled();
  });

  test('refuses an impossible quantity and keeps the old one', async ({ page, isMobile }) => {
    const owner = await provisionOwner('qty');
    await makeProduct(owner, 'Eggs tray', { price: 1000, stock: 9 });
    await signInViaUi(page, owner);
    await page.goto('/pos');
    await page.getByRole('button', { name: /^Add Eggs tray/ }).click();
    await openCart(page, isMobile);
    const qty = page.getByLabel('Quantity of Eggs tray');
    await qty.fill('1,500');
    await qty.press('Enter');
    await expect(page.getByText('could be read two ways')).toBeVisible();
    await expect(qty).toHaveValue('1');
  });

  test('clears the sale only after confirming', async ({ page, isMobile }) => {
    const owner = await provisionOwner('clear');
    await makeProduct(owner, 'Eggs tray', { price: 1000, stock: 9 });
    await signInViaUi(page, owner);
    await page.goto('/pos');
    await page.getByRole('button', { name: /^Add Eggs tray/ }).click();
    await openCart(page, isMobile);
    await page.getByRole('button', { name: 'Clear sale' }).click();
    await page
      .getByRole('alertdialog', { name: 'Clear this sale?' })
      .getByRole('button', { name: 'Cancel' })
      .click();
    await expect(page.getByLabel('Quantity of Eggs tray')).toBeVisible();
    await page.getByRole('button', { name: 'Clear sale' }).click();
    await page
      .getByRole('alertdialog', { name: 'Clear this sale?' })
      .getByRole('button', { name: 'Clear sale' })
      .click();
    await expect(page.getByText('Cart is empty')).toBeVisible();
  });

  test('finds products by name, and says so when nothing matches', async ({ page }) => {
    const owner = await provisionOwner('find');
    await makeProduct(owner, 'Rooibos tea');
    await makeProduct(owner, 'Coffee tin');
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await search(page).fill('roo');
    await expect(page.getByRole('button', { name: /^Add Rooibos tea/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Add Coffee tin/ })).toHaveCount(0);
    await search(page).fill('zzzz');
    await expect(page.getByText('No products match')).toBeVisible();
    // Scanning a code nobody has falls back to a name search instead of failing.
    await scan(page, '0000000000000');
    await expect(page.getByText('No products match')).toBeVisible();
  });

  test('offers the options of a product that comes in several variants', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('variants');
    const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
    const created = await asOwner(owner, 'POST', '/v1/products', {
      name: 'Cotton T-shirt',
      taxCategoryId: taxes.find((t) => t.treatment === 'standard').id,
      sku: 'TSHIRT-S',
      variantName: 'Small',
      sellingPriceCents: 14999,
      trackStock: false,
    });
    await asOwner(owner, 'POST', `/v1/products/${created.productId}/variants`, {
      name: 'Large',
      sku: 'TSHIRT-L',
      sellingPriceCents: 15999,
    });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await page.getByRole('button', { name: /^Add Cotton T-shirt/ }).click();
    const picker = page.getByRole('dialog', { name: 'Cotton T-shirt' });
    await expect(picker).toContainText('Small');
    await picker.getByRole('button', { name: /Large/ }).click();
    await openCart(page, isMobile);
    await expect(page.getByRole('complementary', { name: 'Current sale' })).toContainText(
      'Cotton T-shirt - Large',
    );
    await expect(page.getByRole('button', { name: /Charge R/ })).toContainText('159,99');
  });
});

test.describe('discounts', () => {
  test('an owner discounts a line and the whole sale, and the server agrees with the preview', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('discount');
    await makeProduct(owner, 'Maize meal', { price: 10000, stock: 9, barcode: '6001110000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6001110000011');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await cart.getByRole('button', { name: 'Discount Maize meal' }).click();
    const line = page.getByRole('dialog', { name: /Discount: Maize meal/ });
    await line.getByLabel('Amount').fill('10');
    await expect(line).toContainText('leaving');
    await line.getByRole('button', { name: 'Apply discount' }).click();
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('90,00');

    await cart.getByRole('button', { name: 'Discount the whole sale' }).click();
    const whole = page.getByRole('dialog', { name: 'Discount the whole sale' });
    await whole.getByLabel('Discount type').selectOption('amount');
    await whole.getByLabel('Amount').fill('5');
    await whole.getByLabel('Reason (optional)').fill('Damaged box');
    await whole.getByRole('button', { name: 'Apply discount' }).click();
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('85,00');

    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByRole('dialog', { name: 'Sale complete' })).toBeVisible();

    const [sale] = await salesOf(owner);
    expect(sale.totalCents).toBe(8500); // what the preview showed
    const detail = await asOwner(owner, 'GET', `/v1/sales/${sale.id}`);
    expect(detail).toMatchObject({
      discountCents: 1500,
      discountReason: 'Damaged box',
      subtotalCents: 10000,
    });
  });

  test('a cashier can sell but is not offered discounts', async ({ page, isMobile }) => {
    const owner = await provisionOwner('nodiscount');
    await makeProduct(owner, 'Eggs tray', { price: 8999, stock: 9, barcode: '6002220000011' });
    const cashier = await provisionUser('cashierd');
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/pos');
    await scan(page, '6002220000011');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart.getByLabel('Quantity of Eggs tray')).toBeVisible();
    await expect(cart.getByRole('button', { name: /^Discount/ })).toHaveCount(0);
    await expect(cart.getByRole('button', { name: 'Discount the whole sale' })).toHaveCount(0);

    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByLabel('Cash handed over').fill('100');
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByRole('dialog', { name: 'Sale complete' })).toContainText('Give change');
  });
});

test.describe('stock and safety', () => {
  test('warns about stock but lets the sale through, then asks for a recount', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('lowstock');
    const { variantId } = await makeProduct(owner, 'Last tin', {
      price: 1000,
      stock: 1,
      barcode: '6003330000011',
    });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await scan(page, '6003330000011');
    await scan(page, '6003330000011');
    await scan(page, '6003330000011');
    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart.getByLabel('Quantity of Last tin')).toHaveValue('3');
    await expect(cart).toContainText('Only 1 in stock');

    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    const done = page.getByRole('dialog', { name: 'Sale complete' });
    await expect(done).toContainText('Stock needs a recount');
    await expect(done).toContainText('Last tin');

    const branch = await branchOf(owner);
    const stock = await asOwner(owner, 'GET', `/v1/stock?branchId=${branch.id}`);
    expect(stock.items.find((i) => i.variantId === variantId).quantity).toBe(-2);
  });

  test('keeps every scan while earlier lookups are still in flight', async ({ page, isMobile }) => {
    const owner = await provisionOwner('fastscan');
    await makeProduct(owner, 'Tin A', { price: 1000, stock: 9, barcode: '6001000000101' });
    await makeProduct(owner, 'Tin B', { price: 2000, stock: 9, barcode: '6001000000102' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    // Each lookup takes 300 ms. A scanner types a code in a few milliseconds per
    // character, so the next code is being typed while the last lookup is still
    // running; when that lookup finished it used to wipe the code half-typed.
    await page.route('**/v1/variants/lookup**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    });
    const box = search(page);
    for (const code of ['6001000000101', '6001000000102', '6001000000101', '6001000000101']) {
      await box.pressSequentially(code, { delay: 30 });
      await box.press('Enter');
    }

    await openCart(page, isMobile);
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    await expect(cart.getByLabel('Quantity of Tin A')).toHaveValue('3');
    await expect(cart.getByLabel('Quantity of Tin B')).toHaveValue('1');
    await expect(cart.getByRole('button', { name: /Charge R/ })).toContainText('50,00'); // 3 x 10 + 20
  });

  test('a dropped connection can be retried without charging twice', async ({ page, isMobile }) => {
    const owner = await provisionOwner('retry');
    const { variantId } = await makeProduct(owner, 'Rooibos tea', {
      price: 2000,
      stock: 10,
      barcode: '6008880000011',
    });
    await signInViaUi(page, owner);
    await page.goto('/pos');
    await scan(page, '6008880000011');
    await openCart(page, isMobile);
    await page.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await pay.getByRole('button', { name: /^Exact/ }).click();

    // The server records the sale, but the answer never reaches the till.
    let dropped = false;
    await page.route('**/v1/sales', async (route) => {
      if (route.request().method() === 'POST' && !dropped) {
        dropped = true;
        await route.fetch();
        await route.abort('connectionreset');
      } else {
        await route.continue();
      }
    });
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(pay.getByRole('alert')).toContainText('connection dropped');
    await expect(pay.getByRole('alert')).toContainText('safe');
    await expect(pay).toBeVisible();

    // Pressing it again is safe: the same sale comes back instead of a second charge.
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    const done = page.getByRole('dialog', { name: 'Sale already recorded' });
    await expect(done).toContainText('Nothing was charged a second time');

    expect(await salesOf(owner)).toHaveLength(1);
    const branch = await branchOf(owner);
    const stock = await asOwner(owner, 'GET', `/v1/stock?branchId=${branch.id}`);
    expect(stock.items.find((i) => i.variantId === variantId).quantity).toBe(9); // taken once
  });

  test('every sale gets the next invoice number, in order', async ({ page, isMobile }) => {
    const owner = await provisionOwner('numbers');
    await makeProduct(owner, 'Pen', { price: 500, stock: 20, barcode: '6006660000011' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    const numbers = [];
    for (let i = 0; i < 3; i++) {
      await scan(page, '6006660000011');
      await openCart(page, isMobile);
      await page.getByRole('button', { name: /Charge R/ }).click();
      const pay = page.getByRole('dialog', { name: 'Take payment' });
      await pay.getByRole('button', { name: /^Exact/ }).click();
      await pay.getByRole('button', { name: 'Complete sale' }).click();
      const done = page.getByRole('dialog', { name: 'Sale complete' });
      numbers.push(((await done.textContent()) ?? '').match(/INV-\d{6}/)?.[0]);
      await done.getByRole('button', { name: 'New sale' }).click();
    }
    expect(numbers).toEqual(['INV-000001', 'INV-000002', 'INV-000003']);
  });
});

test.describe('keyboard and scanners', () => {
  test('F2 finds the scan box, typed digits land in it, and F9 takes payment', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Keyboard shortcuts are for tills with a keyboard.');
    const owner = await provisionOwner('keys');
    await makeProduct(owner, 'Pen', { price: 500, stock: 5, barcode: '6006660000099' });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    // Move focus away, as clicking the page would, then type like a scanner.
    await page
      .getByRole('heading', { level: 1, name: 'Point of Sale' })
      .evaluate((el) => el.focus());
    await page.keyboard.type('6006660000099');
    await expect(search(page)).toHaveValue('6006660000099');
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Quantity of Pen')).toHaveValue('1');

    await page.getByRole('button', { name: /^Add Pen/ }).focus();
    await page.keyboard.press('F2');
    await expect(search(page)).toBeFocused();

    await page.keyboard.press('F9');
    await expect(page.getByRole('dialog', { name: 'Take payment' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Take payment' })).toHaveCount(0);
  });
});

test.describe('on a phone', () => {
  test('the till and its sheet fit the screen', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const owner = await provisionOwner('phone');
    await makeProduct(owner, 'A product with a rather long name to test wrapping', {
      price: 8999,
      stock: 5,
    });
    await signInViaUi(page, owner);
    await page.goto('/pos');

    await page.getByRole('button', { name: /^Add A product with a rather long name/ }).click();
    const noSideways = async (label) => {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, label).toBeLessThanOrEqual(0);
    };
    await noSideways('products');
    await page.getByRole('button', { name: /View sale/ }).click();
    await expect(page.getByLabel(/Quantity of A product/)).toBeVisible();
    await noSideways('sale sheet');
    await page.getByRole('button', { name: /Charge R/ }).click();
    await expect(page.getByRole('dialog', { name: 'Take payment' })).toBeVisible();
    await noSideways('payment');
  });
});
