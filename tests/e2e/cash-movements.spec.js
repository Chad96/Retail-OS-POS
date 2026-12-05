import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });
const asUser = (user, businessId, method, path, body) =>
  api(user, method, path, { businessId, body });

const branchOf = async (owner) => (await asOwner(owner, 'GET', '/v1/branches'))[0];

async function makeRegister(owner, name = 'Till 1', extra = {}) {
  const branch = await branchOf(owner);
  return asOwner(owner, 'POST', '/v1/registers', { branchId: branch.id, name, ...extra });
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

test.describe('cash in and out', () => {
  test('a cashier records a payout, is stopped above the limit, and closes with the right count', async ({
    page,
  }) => {
    const owner = await provisionOwner('cashflow');
    const register = await makeRegister(owner);
    const cashier = await makeCashier(owner, 'cashiercash');
    await asUser(cashier, owner.businessId, 'POST', '/v1/shifts', {
      registerId: register.id,
      openingFloatCents: 10000,
    });
    await signInViaUi(page, cashier);
    await page.goto('/registers');

    // A payout within the limit (R200 by default).
    await page.getByRole('button', { name: 'Cash in or out' }).click();
    const dialog = page.getByRole('dialog', { name: 'Cash in or out' });
    await dialog.getByText('Pay out', { exact: true }).click();
    await dialog.getByLabel('Amount').fill('50');
    await dialog.getByLabel('Reason').fill('Paid the delivery driver');
    await dialog.getByRole('button', { name: 'Record' }).click();
    await expect(dialog).toBeHidden();

    // A bigger one needs a manager: the server says so.
    await page.getByRole('button', { name: 'Cash in or out' }).click();
    const big = page.getByRole('dialog', { name: 'Cash in or out' });
    await big.getByText('Pay out', { exact: true }).click();
    await big.getByLabel('Amount').fill('250');
    await big.getByLabel('Reason').fill('Landlord');
    await big.getByRole('button', { name: 'Record' }).click();
    await expect(big).toContainText(/above R\s?200[.,]00 need a manager/);
    await big.getByRole('button', { name: 'Cancel' }).click();

    // A reason is always required.
    await page.getByRole('button', { name: 'Cash in or out' }).click();
    const noReason = page.getByRole('dialog', { name: 'Cash in or out' });
    await noReason.getByLabel('Amount').fill('10');
    await noReason.getByRole('button', { name: 'Record' }).click();
    await expect(noReason).toContainText('Give a reason');
    await noReason.getByRole('button', { name: 'Cancel' }).click();

    // The shift shows what was recorded, and the count is R100 float - R50 paid out.
    await page.getByRole('button', { name: 'See this shift' }).click();
    const detail = page.getByRole('dialog', { name: /Shift on Till 1/ });
    await expect(detail).toContainText('Paid the delivery driver');
    await detail.getByRole('button', { name: 'Close' }).last().click();

    await page.getByRole('button', { name: 'Close register' }).click();
    const close = page.getByRole('dialog', { name: 'Close register' });
    await close.getByLabel('Cash counted in the drawer').fill('50');
    await close.getByRole('button', { name: 'Close register' }).click();
    await expect(close).toContainText('Exactly right');
  });
});

test.describe('review and the end-of-day report', () => {
  test('a manager reviews a close flagged for a large difference, once', async ({ page }) => {
    const owner = await provisionOwner('reviewflow');
    const register = await makeRegister(owner, 'Till 1', { varianceLimitCents: 1000 });
    const cashier = await makeCashier(owner, 'cashierrev');
    const shift = await asUser(cashier, owner.businessId, 'POST', '/v1/shifts', {
      registerId: register.id,
      openingFloatCents: 5000,
    });
    // Counted R40 over: far beyond the R10 limit.
    const closed = await asUser(cashier, owner.businessId, 'POST', `/v1/shifts/${shift.id}/close`, {
      countedCents: 9000,
      reason: 'Found an envelope',
    });
    expect(closed.reviewRequired).toBe(true);

    await signInViaUi(page, owner);
    await page.goto('/registers');
    await page.getByLabel('Only shifts that need a review').check({ force: true });
    const row = page.getByRole('row', { name: /Till 1/ }).filter({ hasText: 'Needs review' });
    await expect(row).toBeVisible();
    await row.click();

    const detail = page.getByRole('dialog', { name: /Shift on Till 1/ });
    await expect(detail).toContainText('Found an envelope');
    await detail.getByLabel('Review note (optional)').fill('Spoke to the cashier, it was a tip');
    await detail.getByRole('button', { name: 'Mark as reviewed' }).click();
    await expect(detail).toContainText('Reviewed by');
    await expect(detail).toContainText('it was a tip');
    await expect(detail.getByRole('button', { name: 'Mark as reviewed' })).toHaveCount(0);
    await detail.getByRole('button', { name: 'Close' }).last().click();

    // It no longer needs review.
    await expect(page.getByText('Nothing needs review')).toBeVisible();
  });

  test('prints the end-of-day report for a closed shift', async ({ page }) => {
    const owner = await provisionOwner('reportflow');
    const register = await makeRegister(owner);
    const shift = await asOwner(owner, 'POST', '/v1/shifts', {
      registerId: register.id,
      openingFloatCents: 10000,
    });
    await asOwner(owner, 'POST', `/v1/shifts/${shift.id}/movements`, {
      kind: 'cash_in',
      amountCents: 2000,
      reason: 'Float top-up',
    });
    await asOwner(owner, 'POST', `/v1/shifts/${shift.id}/close`, { countedCents: 12000 });

    await signInViaUi(page, owner);
    await page.goto('/registers');
    await page
      .getByRole('row', { name: /Till 1/ })
      .filter({ hasText: 'Exactly right' })
      .click();
    const detail = page.getByRole('dialog', { name: /Shift on Till 1/ });

    // Capture what would be printed instead of opening the print dialog.
    await page.evaluate(() => {
      window.print = () => {
        window.__printed = document.querySelector('.receipt-print-root')?.textContent ?? '';
        window.dispatchEvent(new Event('afterprint'));
      };
    });
    // Parts that do not apply to this shift (a review, a reason) must not show as "null".
    await expect(detail).not.toContainText('null');
    await detail.getByRole('button', { name: 'Print report' }).click();
    await expect
      .poll(() => page.evaluate(() => window.__printed ?? ''))
      .toContain('End-of-day report');
    const printed = await page.evaluate(() => window.__printed);
    expect(printed).toContain('Till 1');
    expect(printed).toContain('Float top-up');
    expect(printed).toContain('Should be in the drawer');
    expect(printed).toContain('Exactly right');
    // The print root is cleaned up afterwards.
    await expect(page.locator('.receipt-print-root')).toHaveCount(0);
  });
});
