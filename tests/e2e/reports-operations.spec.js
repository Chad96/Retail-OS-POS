import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name, { price = 5000, cost = 2000 } = {}) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `OP-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
    sellingPriceCents: price,
    costPriceCents: cost,
    trackStock: true,
  });
  const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
  await asOwner(owner, 'POST', '/v1/stock/adjustments', {
    branchId: branch.id,
    variantId: created.variantId,
    quantity: 50,
    reason: 'stock_in',
  });
  return { ...created, branchId: branch.id };
}

const sell = (owner, branchId, variantId, quantity) =>
  asOwner(owner, 'POST', '/v1/sales', {
    branchId,
    idempotencyKey: `e2e${Math.random().toString(36).slice(2, 14)}`,
    items: [{ variantId, quantity }],
    payments: [{ method: 'cash', tenderedCents: quantity * 5000 }],
  });

test.describe('stock, VAT and register reports', () => {
  test('an owner sees stock value, VAT by rate and a shift that was short', async ({ page }) => {
    const owner = await provisionOwner('ops-reports');
    const tea = await makeProduct(owner, 'Rooibos Tea');

    // A shift: R100 float, R100 of cash sales, R5 short when counted.
    const register = await asOwner(owner, 'POST', '/v1/registers', {
      branchId: tea.branchId,
      name: 'Front till',
    });
    const shift = await asOwner(owner, 'POST', '/v1/shifts', {
      registerId: register.id,
      openingFloatCents: 10000,
    });
    const sale = await sell(owner, tea.branchId, tea.variantId, 2); // R100.00, 48 left
    const detail = await asOwner(owner, 'GET', `/v1/sales/${sale.saleId}`);
    await asOwner(owner, 'POST', `/v1/sales/${sale.saleId}/refunds`, {
      branchId: tea.branchId,
      idempotencyKey: `e2erf${Math.random().toString(36).slice(2, 12)}`,
      reason: 'Faulty',
      items: [{ lineNo: detail.items[0].lineNo, quantity: 1 }],
      payments: [{ method: 'cash' }],
    }); // R50 back, restocked: 49 left
    await asOwner(owner, 'POST', `/v1/shifts/${shift.id}/close`, {
      countedCents: 14500, // expected 10000 + 10000 - 5000 = 15000
      reason: 'Short on change',
    });

    await signInViaUi(page, owner);

    // Stock value: 49 units at R20 cost and R50 price.
    await page.goto('/reports/stock');
    await expect(page.getByRole('heading', { name: 'Stock value', level: 1 })).toBeVisible();
    const tiles = page.locator('.report-tiles');
    await expect(tiles).toContainText('Stock at cost');
    await expect(tiles).toContainText('980,00');
    await expect(tiles).toContainText('2');
    await expect(tiles).toContainText('450,00');
    await expect(
      page.getByRole('table', { name: 'Products holding the most value' }),
    ).toContainText('Rooibos Tea');
    await expect(page.locator('main')).not.toContainText('null');
    const [stockCsv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export Most valuable products (CSV)' }).click(),
    ]);
    expect(stockCsv.suggestedFilename()).toMatch(/^stock-products-\d{4}-\d{2}-\d{2}\.csv$/);

    // The links across the report screens work.
    await page
      .getByRole('navigation', { name: 'Reports' })
      .getByRole('link', { name: 'VAT' })
      .click();
    await expect(page.getByRole('heading', { name: 'VAT', level: 1 })).toBeVisible();
    await page.getByLabel('Period').selectOption('today');
    // Net R50.00 incl VAT = R43.48 excl and R6.52 VAT.
    const vat = page.locator('.report-tiles');
    await expect(vat).toContainText('6,52');
    await expect(vat).toContainText('43,48');
    await expect(page.getByText('A working summary, not a VAT return')).toBeVisible();
    await expect(page.getByRole('table', { name: 'VAT by tax category and rate' })).toContainText(
      '15%',
    );
    const [vatCsv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export CSV' }).click(),
    ]);
    expect(vatCsv.suggestedFilename()).toMatch(/^vat-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);

    // Register reconciliation: expected R150.00, counted R145.00, R5.00 short.
    await page
      .getByRole('navigation', { name: 'Reports' })
      .getByRole('link', { name: 'Registers' })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Register reconciliation', level: 1 }),
    ).toBeVisible();
    await page.getByLabel('Period').selectOption('today');
    const table = page.getByRole('table', { name: 'Shifts opened in this period' });
    await expect(table).toContainText('Front till');
    await expect(table).toContainText('150,00');
    await expect(table).toContainText('145,00');
    await expect(table).toContainText('Short on change');
    await expect(page.locator('.report-tiles')).toContainText('Cash short');
    await expect(page.locator('.report-tiles')).toContainText('5,00');

    // Printing is offered on every report.
    await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible();
  });

  test('a cashier cannot open the new reports', async ({ page }) => {
    const owner = await provisionOwner('ops-cashier');
    const cashier = await provisionUser('ops-cashier-user', { fullName: 'Casey Cashier' });
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
      branchIds: [],
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    for (const path of ['/reports/stock', '/reports/vat', '/reports/registers']) {
      await page.goto(path);
      await expect(page.locator('.report-tiles')).toHaveCount(0);
      await expect(page.locator('main')).not.toContainText('Stock at selling price');
    }
  });

  test('the new reports fit a phone without scrolling sideways', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'a phone-only check');
    const owner = await provisionOwner('ops-phone');
    const tea = await makeProduct(owner, 'Rooibos Tea');
    await sell(owner, tea.branchId, tea.variantId, 2);
    await signInViaUi(page, owner);
    for (const path of ['/reports/stock', '/reports/vat', '/reports/registers']) {
      await page.goto(path);
      await expect(page.locator('.report-nav')).toBeVisible();
      const fits = await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      );
      expect(fits, path).toBe(true);
    }
  });
});
