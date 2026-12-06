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
    sku: `OR-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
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

/** An offline sale sent straight to the server, as a till would when its connection returns. */
async function syncedOfflineSale(owner, product, { quantity = 2, priceNow } = {}) {
  const snap = await asOwner(owner, 'GET', '/v1/offline/snapshot');
  if (priceNow !== undefined) {
    await asOwner(owner, 'PATCH', `/v1/variants/${product.variantId}`, {
      sellingPriceCents: priceNow,
    });
  }
  return asOwner(owner, 'POST', '/v1/offline/sales', {
    idempotencyKey: `e2e${Math.random().toString(36).slice(2, 14)}x`,
    branchId: product.branchId,
    snapshotId: snap.snapshotId,
    soldAt: new Date().toISOString(),
    deviceId: 'device-e2e-0001',
    localRef: `OFF-E2E-${Math.floor(Math.random() * 9000 + 1000)}`,
    items: [{ variantId: product.variantId, quantity }],
    cashTenderedCents: quantity * 5000,
  });
}

test.describe('offline sale review', () => {
  test('a manager sees what differed, reviews it with a note, and the sale is untouched', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('offline-review');
    const tea = await makeProduct(owner, 'Rooibos Tea');
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    // A price changed while a till was offline: it sold at R50, today it is R60.
    const sale = await syncedOfflineSale(owner, tea, { priceNow: 6000 });
    expect(sale.status).toBe('needs_review');

    await signInViaUi(page, owner);
    await page.goto('/offline-review');
    await expect(
      page.getByRole('heading', { name: 'Offline sale review', level: 1 }),
    ).toBeVisible();
    await expect(page.getByText('1 offline sale is waiting for review')).toBeVisible();
    const table = page.getByRole('table', { name: 'Offline sales with differences' });
    await expect(table).toContainText(sale.invoiceNumber);
    await expect(table).toContainText('Price changed: Rooibos Tea');
    await expect(table).toContainText('50,00');
    await expect(table).toContainText('60,00');
    await expect(table).toContainText('Waiting for review');
    if (!isMobile) {
      await expect(
        page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('link', {
          name: 'Offline sale review',
        }),
      ).toBeVisible();
    }

    await table.getByRole('button', { name: 'Review' }).click();
    const dialog = page.getByRole('dialog', { name: `Review ${sale.invoiceNumber}` });
    await expect(dialog).toContainText('do not change');
    await dialog.getByLabel('Note (optional)').fill('Price was corrected at 10:00');
    await dialog.getByRole('button', { name: 'Mark as reviewed' }).click();
    await expect(page.getByText('Nothing is waiting for review.')).toBeVisible();
    await expect(page.getByText('Nothing to review')).toBeVisible();

    await page.getByLabel('Show').selectOption('reviewed');
    await expect(table).toContainText('Reviewed');
    await expect(table).toContainText('Price was corrected at 10:00');
    await expect(table.getByRole('button', { name: 'Review' })).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('null');

    // The sale is exactly as it was recorded.
    const recorded = await asOwner(owner, 'GET', `/v1/sales/${sale.saleId}`);
    expect(recorded.totalCents).toBe(10000);
    expect(recorded.invoiceNumber).toBe(sale.invoiceNumber);
  });

  test('two tills that sold the same stock are both recorded, and the second is flagged', async ({
    page,
  }) => {
    const owner = await provisionOwner('offline-twotills');
    const tea = await makeProduct(owner, 'Rooibos Tea', { stock: 50 });
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    const first = await syncedOfflineSale(owner, tea, { quantity: 30 });
    const second = await syncedOfflineSale(owner, tea, { quantity: 30 });
    expect(first.status).toBe('synced');
    expect(second.status).toBe('needs_review');

    await signInViaUi(page, owner);
    await page.goto('/offline-review');
    const table = page.getByRole('table', { name: 'Offline sales with differences' });
    await expect(table).toContainText(second.invoiceNumber);
    await expect(table).not.toContainText(first.invoiceNumber);
    await expect(table).toContainText('Stock needs a recount: Rooibos Tea');
    await expect(table).toContainText('-10');
  });

  test('a cashier has no review screen', async ({ page }) => {
    const owner = await provisionOwner('offline-review-cashier');
    const cashier = await provisionUser('or-cashier', { fullName: 'Casey Cashier' });
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
      branchIds: [],
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/offline-review');
    await expect(page.getByRole('table', { name: 'Offline sales with differences' })).toHaveCount(
      0,
    );
    await expect(page.getByRole('link', { name: 'Offline sale review' })).toHaveCount(0);
  });

  test('the review screen fits a phone', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'a phone-only check');
    const owner = await provisionOwner('offline-review-phone');
    await signInViaUi(page, owner);
    await page.goto('/offline-review');
    await expect(
      page.getByRole('heading', { name: 'Offline sale review', level: 1 }),
    ).toBeVisible();
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
  });
});
