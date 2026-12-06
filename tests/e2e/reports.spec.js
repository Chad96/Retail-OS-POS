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
    sku: `RP-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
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

test.describe('reports', () => {
  test('shows the day’s sales, refunds, VAT, profit and breakdowns, and downloads a CSV', async ({
    page,
  }) => {
    const owner = await provisionOwner('reports');
    const tea = await makeProduct(owner, 'Rooibos Tea');
    const bread = await makeProduct(owner, 'White Bread');
    const sale = await sell(owner, tea.branchId, tea.variantId, 4); // R200.00
    await sell(owner, bread.branchId, bread.variantId, 1); // R50.00
    const detail = await asOwner(owner, 'GET', `/v1/sales/${sale.saleId}`);
    await asOwner(owner, 'POST', `/v1/sales/${sale.saleId}/refunds`, {
      branchId: tea.branchId,
      idempotencyKey: `e2erf${Math.random().toString(36).slice(2, 12)}`,
      reason: 'Faulty',
      items: [{ lineNo: detail.items[0].lineNo, quantity: 1 }],
      payments: [{ method: 'cash' }],
    });

    await signInViaUi(page, owner);

    // The dashboard's Today panel now has the real figures: R250 sold less R50 refunded.
    await page.goto('/');
    const today = page.getByRole('region', { name: 'Today' });
    await expect(today).toContainText('Net sales');
    await expect(today).toContainText('200,00');

    await page.goto('/reports');
    await page.getByLabel('Period').selectOption('today');
    await expect(page.getByText('Net sales excl. VAT')).toBeVisible();
    const tiles = page.locator('.report-tiles');
    // Net R200.00 incl VAT: R173.91 excl VAT and R26.09 VAT; cost of 3 units R60.00 + 1 unit R20.00 less 1 refunded.
    await expect(tiles).toContainText('200,00');
    await expect(tiles).toContainText('173,91');
    await expect(tiles).toContainText('26,09');
    await expect(tiles).toContainText('Gross profit');
    await expect(tiles).toContainText('93,91'); // 173.91 - (3 + 1) x 20.00
    await expect(tiles).toContainText('Margin');

    await expect(page.getByRole('table', { name: 'Best selling products' })).toContainText(
      'Rooibos Tea',
    );
    await expect(page.getByRole('table', { name: 'Money by payment method' })).toContainText(
      'Cash',
    );
    await expect(page.getByRole('table', { name: 'Sales by category' })).toContainText(
      'Uncategorised',
    );
    await expect(page.locator('main')).not.toContainText('null');

    // Grouping and the period change the report.
    await page.getByLabel('Group by').selectOption('week');
    await expect(page.getByRole('heading', { name: 'Net sales by week' })).toBeVisible();
    await page.getByLabel('Period').selectOption('last-month');
    await expect(page.getByText('No sales in this period').first()).toBeVisible();

    // Export a section as a CSV.
    await page.getByLabel('Period').selectOption('today');
    await expect(tiles).toContainText('173,91');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export Best sellers (CSV)' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(
      /^sales-products-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
  });

  test('a cashier has no Reports, and the dashboard says where their sales are', async ({
    page,
  }) => {
    const owner = await provisionOwner('reports-cashier');
    const cashier = await provisionUser('rp-cashier', { fullName: 'Casey Cashier' });
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
      branchIds: [],
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today' })).toContainText(
      'Your sales are under Sales',
    );
    await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0);
    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: 'Net sales by day' })).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('Gross profit');
  });

  test('the report fits a phone without scrolling sideways', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'a phone-only check');
    const owner = await provisionOwner('reports-phone');
    const tea = await makeProduct(owner, 'Rooibos Tea');
    await sell(owner, tea.branchId, tea.variantId, 2);
    await signInViaUi(page, owner);
    await page.goto('/reports');
    await expect(page.getByText('Net sales excl. VAT')).toBeVisible();
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
  });
});
