import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name, { price = 5000, stock = 10, barcode } = {}) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `RF-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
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

/** Rings up a card sale through the API, so the browser test can start from the sales list. */
async function sellByCard(owner, product, quantity) {
  const total = (await asOwner(owner, 'GET', `/v1/products?pageSize=100`)).items.find(
    (p) => p.defaultVariant.id === product.variantId,
  ).defaultVariant.sellingPriceCents;
  return asOwner(owner, 'POST', '/v1/sales', {
    branchId: product.branchId,
    idempotencyKey: `e2e_${++counter}_${Math.random().toString(36).slice(2)}_${Date.now()}`,
    items: [{ variantId: product.variantId, quantity }],
    payments: [{ method: 'card', amountCents: total * quantity, reference: 'AUTH-E2E' }],
  });
}

const levelOf = async (owner, product) =>
  (await asOwner(owner, 'GET', `/v1/stock?branchId=${product.branchId}&pageSize=100`)).items.find(
    (i) => i.variantId === product.variantId,
  ).quantity;

async function openSale(page, invoice) {
  await page.goto('/sales');
  await page.getByRole('button', { name: invoice }).click();
  return page.getByRole('dialog', { name: `Receipt ${invoice}` });
}

test.describe('refunds', () => {
  test('refunds part of a sale in cash, restocks it, and shows the credit note', async ({
    page,
  }) => {
    const owner = await provisionOwner('refundpart');
    const product = await makeProduct(owner, 'Rooibos tea', { price: 5000, stock: 10 });
    const sale = await sellByCard(owner, product, 3);
    expect(await levelOf(owner, product)).toBe(7);
    await signInViaUi(page, owner);

    const receipt = await openSale(page, sale.invoiceNumber);
    await receipt.getByRole('button', { name: 'Refund or exchange' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refund or exchange' });
    await expect(dialog).toContainText(sale.invoiceNumber);

    // Nothing chosen yet: it says so rather than guessing.
    await dialog.getByRole('button', { name: 'Refund' }).last().click();
    await expect(dialog).toContainText('Choose at least one item to refund');

    await dialog.getByLabel('Quantity of Rooibos tea to refund').fill('2');
    await dialog.getByLabel('Reason').fill('Faulty');
    // 2 x R50.00 = R100.00, all back in cash.
    await expect(dialog).toContainText('To pay back');
    await expect(dialog).toContainText('100,00');
    await dialog.getByRole('button', { name: /^Refund R/ }).click();

    // The credit note, numbered and tied to the invoice.
    const note = page.getByRole('dialog', { name: /^Credit note CN-\d{6}$/ });
    const slip = note.getByRole('article');
    await expect(slip).toContainText('Credit note');
    await expect(slip).toContainText(sale.invoiceNumber);
    await expect(slip).toContainText('Faulty');
    await expect(slip).toContainText('Rooibos tea');
    await expect(note.getByRole('button', { name: 'Print credit note' })).toBeVisible();
    await note.getByRole('button', { name: 'Close' }).last().click();

    // The sale now lists the refund, and the stock is back.
    await expect(receipt.getByText('Refunds on this sale')).toBeVisible();
    await expect(receipt).toContainText('CN-');
    expect(await levelOf(owner, product)).toBe(9);

    // The history flags it as partly refunded.
    await receipt.getByRole('button', { name: 'Close' }).last().click();
    await expect(page.getByText('Part refunded')).toBeVisible();
  });

  test('refunds a whole sale and then offers no further refund', async ({ page }) => {
    const owner = await provisionOwner('refundall');
    const product = await makeProduct(owner, 'Maize meal', { price: 6000, stock: 5 });
    const sale = await sellByCard(owner, product, 1);
    await signInViaUi(page, owner);

    const receipt = await openSale(page, sale.invoiceNumber);
    await receipt.getByRole('button', { name: 'Refund or exchange' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refund or exchange' });
    await dialog.getByRole('button', { name: 'Refund all of Maize meal' }).click();
    await dialog.getByLabel('Reason').fill('Changed their mind');
    // Back to the card it was paid on.
    await dialog.getByLabel('Back to the card (optional)').fill('60');
    await dialog.getByLabel('Card refund reference').fill('RF-AUTH-1');
    await dialog.getByRole('button', { name: /^Refund R/ }).click();

    const note = page.getByRole('dialog', { name: /^Credit note CN-/ });
    await expect(note.getByRole('article')).toContainText('RF-AUTH-1');
    await note.getByRole('button', { name: 'Close' }).last().click();

    // Nothing left to refund: the button is gone.
    await expect(receipt.getByRole('button', { name: 'Refund or exchange' })).toHaveCount(0);
    expect(await levelOf(owner, product)).toBe(5);
    await receipt.getByRole('button', { name: 'Close' }).last().click();
    await expect(page.getByText('Refunded', { exact: true })).toBeVisible();
  });

  test('asks for a card reference and refuses a card amount above what was paid by card', async ({
    page,
  }) => {
    const owner = await provisionOwner('refundcard');
    const product = await makeProduct(owner, 'Sugar', { price: 4000, stock: 5 });
    const sale = await sellByCard(owner, product, 1);
    await signInViaUi(page, owner);

    const receipt = await openSale(page, sale.invoiceNumber);
    await receipt.getByRole('button', { name: 'Refund or exchange' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refund or exchange' });
    await dialog.getByRole('button', { name: 'Refund all of Sugar' }).click();
    await dialog.getByLabel('Reason').fill('Wrong item');

    await dialog.getByLabel('Back to the card (optional)').fill('40');
    await dialog.getByRole('button', { name: /^Refund R/ }).click();
    await expect(dialog).toContainText('Enter the reference shown on the card machine');

    await dialog.getByLabel('Back to the card (optional)').fill('90');
    await dialog.getByLabel('Card refund reference').fill('RF-X');
    await dialog.getByRole('button', { name: /^Refund R/ }).click();
    await expect(dialog).toContainText('Only R');
    // Nothing was refunded.
    expect(await levelOf(owner, product)).toBe(4);
  });

  test('a cashier can read a sale but is not offered a refund', async ({ page }) => {
    const owner = await provisionOwner('refundrole');
    const product = await makeProduct(owner, 'Salt', { price: 2000, stock: 5 });
    const sale = await sellByCard(owner, product, 1);
    const cashier = await provisionUser('cashierr');
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    const receipt = await openSale(page, sale.invoiceNumber);
    await expect(receipt.getByRole('article')).toContainText('Salt');
    await expect(receipt.getByRole('button', { name: 'Refund or exchange' })).toHaveCount(0);
  });

  test('an exchange takes items back, then rings up the replacement noting what it replaces', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('exchange');
    const old = await makeProduct(owner, 'Blue shirt', { price: 8000, stock: 5 });
    await makeProduct(owner, 'Red shirt', { price: 8000, stock: 5, barcode: '6003330000011' });
    const sale = await sellByCard(owner, old, 1);
    await signInViaUi(page, owner);

    const receipt = await openSale(page, sale.invoiceNumber);
    await receipt.getByRole('button', { name: 'Refund or exchange' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refund or exchange' });
    await dialog.getByRole('button', { name: 'Refund all of Blue shirt' }).click();
    await dialog.getByLabel('Reason').fill('Wrong colour');
    await dialog.getByText('Exchange', { exact: true }).click();
    await dialog.getByLabel('Back to the card (optional)').fill('80');
    await dialog.getByLabel('Card refund reference').fill('RF-EX-1');
    await dialog.getByRole('button', { name: /^Refund R/ }).click();

    const note = page.getByRole('dialog', { name: /^Credit note CN-/ });
    await expect(note.getByRole('article')).toContainText('Exchange');
    const creditNumber = (await note.getByRole('article').textContent())?.match(/CN-\d{6}/)?.[0];
    await note.getByRole('button', { name: 'Ring up the replacement' }).click();

    // Now at the till, with the exchange noted.
    await expect(page).toHaveURL(/\/pos\?exchange=CN-/);
    await page.getByLabel('Scan or search products').fill('6003330000011');
    await page.getByLabel('Scan or search products').press('Enter');
    if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
    const cart = page.getByRole('complementary', { name: 'Current sale' });
    // The exchange stays noted on the sale itself, not only in a passing message.
    await expect(cart).toContainText(`credit note ${creditNumber}`);
    await cart.getByRole('button', { name: /Charge R/ }).click();
    const pay = page.getByRole('dialog', { name: 'Take payment' });
    await expect(pay).toContainText(`credit note ${creditNumber}`);
    await pay.getByLabel('Cash handed over').fill('80');
    await pay.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByRole('dialog', { name: 'Sale complete' })).toContainText(/INV-\d{6}/);

    // The new sale carries the note, so the two records can be matched up.
    const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
    const sales = await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}`);
    const replacement = sales.items.find((s) => s.id !== sale.saleId);
    const detail = await asOwner(owner, 'GET', `/v1/sales/${replacement.id}`);
    expect(detail.note).toContain(creditNumber);
    expect(detail.note).toContain(sale.invoiceNumber);
  });
});
