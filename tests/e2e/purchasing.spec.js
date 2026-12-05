import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

/** A product whose stock is counted, so it can be ordered. */
async function makeProduct(owner, name) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `PU-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
    sellingPriceCents: 9000,
    costPriceCents: 4500,
    trackStock: true,
  });
  const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
  await asOwner(owner, 'POST', '/v1/stock/adjustments', {
    branchId: branch.id,
    variantId: created.variantId,
    quantity: 5,
    reason: 'stock_in',
  });
  return created;
}

const makeSupplier = (owner, name = 'Cape Wholesalers') =>
  asOwner(owner, 'POST', '/v1/suppliers', { name });

/** Adds an item to the order being edited, with a quantity and an agreed unit cost. */
async function addItem(page, name, quantity, cost) {
  await page.getByLabel('Add items').fill(name);
  await page.getByRole('button', { name: `Add ${name}` }).click();
  await page.getByLabel(`Quantity of ${name}`).fill(String(quantity));
  await page.getByLabel(`Unit cost of ${name}, excluding VAT`).fill(String(cost));
}

test.describe('suppliers', () => {
  test('a manager adds, edits, archives and restores a supplier', async ({ page }) => {
    const owner = await provisionOwner('suppliers');
    await signInViaUi(page, owner);
    await page.goto('/suppliers');
    await expect(page.getByText('No suppliers yet')).toBeVisible();

    await page.getByRole('button', { name: 'Add supplier' }).first().click();
    const add = page.getByRole('dialog', { name: 'Add a supplier' });
    await add.getByLabel('Name').fill('Karoo Dairy');
    await add.getByLabel('Contact person').fill('Pieter');
    await add.getByLabel('Payment terms').fill('30 days from invoice');
    await add.getByRole('button', { name: 'Add supplier' }).click();
    await expect(page.getByRole('row', { name: /Karoo Dairy/ })).toBeVisible();
    await expect(page.getByText('30 days from invoice')).toBeVisible();

    // Edit it.
    await page.getByRole('row', { name: /Karoo Dairy/ }).click();
    const edit = page.getByRole('dialog', { name: 'Karoo Dairy' });
    await edit.getByLabel('Phone').fill('023 555 0101');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('023 555 0101')).toBeVisible();

    // Archive it: it leaves the active list, and comes back when restored.
    await page.getByRole('button', { name: 'Archive Karoo Dairy' }).click();
    await page
      .getByRole('alertdialog', { name: /Archive Karoo Dairy/ })
      .getByRole('button', { name: 'Archive' })
      .click();
    await expect(page.getByText('No suppliers yet')).toBeVisible();
    await page.getByLabel('Show').selectOption('archived');
    await expect(page.getByRole('row', { name: /Karoo Dairy/ })).toBeVisible();
    await page.getByRole('button', { name: 'Restore Karoo Dairy' }).click();
    await page.getByLabel('Show').selectOption('active');
    await expect(page.getByRole('row', { name: /Karoo Dairy/ })).toBeVisible();
    await expect(page.locator('main')).not.toContainText('null');
  });

  test('a cashier has no access to suppliers or purchase orders', async ({ page }) => {
    const owner = await provisionOwner('nopurchasing');
    const cashier = await provisionUser('cashierpo');
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });
    await signInViaUi(page, cashier);

    await page.goto('/suppliers');
    await expect(page).toHaveURL(/no-access/);
    await page.goto('/purchases');
    await expect(page).toHaveURL(/no-access/);
  });
});

test.describe('purchase orders', () => {
  test('raises an order within the approval limit, which is approved on submitting', async ({
    page,
  }) => {
    const owner = await provisionOwner('pofast');
    await makeProduct(owner, 'Rooibos tea');
    await makeSupplier(owner);
    await signInViaUi(page, owner);

    await page.goto('/purchases');
    await expect(page.getByText('No purchase orders yet')).toBeVisible();
    await page.getByRole('button', { name: 'New purchase order' }).click();
    await expect(page.getByRole('heading', { name: 'New purchase order' })).toBeVisible();

    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: 'Cape Wholesalers' });
    await addItem(page, 'Rooibos tea', 10, '45.00');
    // 10 x R45.00, shown as a preview; the server works out the real total.
    await expect(page.locator('.po-total')).toContainText(/450,00/);
    await expect(page.getByText(/within the approval limit/)).toBeVisible();

    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByRole('heading', { name: /^PO-\d{6}$/ })).toBeVisible();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(
      page.getByText('Automatically, as it was within the approval limit'),
    ).toBeVisible();
    await expect(page.locator('main')).not.toContainText('null');

    // It is in the list, with its number.
    await page.goto('/purchases');
    await expect(page.getByRole('link', { name: /^PO-\d{6}$/ })).toBeVisible();
  });

  test('the order editor never scrolls sideways, even with items in it', async ({ page }) => {
    const owner = await provisionOwner('powide');
    await makeProduct(owner, 'Rooibos tea');
    await makeSupplier(owner);
    await signInViaUi(page, owner);
    await page.goto('/purchases/new');
    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: 'Cape Wholesalers' });

    const sideways = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    expect(await sideways()).toBeLessThanOrEqual(0);
    await addItem(page, 'Rooibos tea', 10, '45.00');
    // The items table may scroll inside its own box, but the page itself must not move.
    expect(await sideways()).toBeLessThanOrEqual(0);
    await page.getByLabel('Unit cost of Rooibos tea, excluding VAT').focus();
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
    // And the buttons below it stay reachable.
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByRole('heading', { name: /^PO-\d{6}$/ })).toBeVisible();
  });

  test('an order above the limit waits for approval, and can be declined and sent again', async ({
    page,
  }) => {
    const owner = await provisionOwner('powait');
    await makeProduct(owner, 'Maize meal');
    await makeSupplier(owner);
    await signInViaUi(page, owner);
    await page.goto('/purchases/new');

    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: 'Cape Wholesalers' });
    // 100 x R70.00 = R7 000.00, above the R5 000 default.
    await addItem(page, 'Maize meal', 100, '70.00');
    await expect(page.getByText(/above the approval limit/)).toBeVisible();
    await page.getByRole('button', { name: 'Submit' }).click();

    await expect(page.getByRole('heading', { name: /^PO-\d{6}$/ })).toBeVisible();
    await expect(page.getByText('Waiting for approval').first()).toBeVisible();
    const number = (await page.getByRole('heading', { level: 1 }).textContent())?.trim();

    // Decline it, with a reason: it goes back to a draft.
    await page.getByRole('button', { name: 'Decline' }).click();
    const decline = page.getByRole('dialog', { name: `Decline ${number}` });
    await decline.getByLabel('Why are you declining it?').fill('Too much stock already');
    await decline.getByRole('button', { name: 'Decline' }).click();
    await expect(page.getByText('Sent back for changes')).toBeVisible();
    await expect(page.getByText(/Too much stock already/)).toBeVisible();
    // The number is kept.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(number ?? '');

    // Make it smaller and send it again: now within the limit, so it is approved.
    await page.getByLabel('Quantity of Maize meal').fill('10');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(number ?? '');
  });

  test('approves an order that is waiting, and records that it was their own', async ({ page }) => {
    const owner = await provisionOwner('poapprove');
    await makeProduct(owner, 'Sugar');
    await makeSupplier(owner);
    await signInViaUi(page, owner);
    await page.goto('/purchases/new');
    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: 'Cape Wholesalers' });
    await addItem(page, 'Sugar', 100, '70.00');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Waiting for approval').first()).toBeVisible();

    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/their own order/)).toBeVisible();
    // Nothing more to do on an approved order except cancel it.
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancel order' })).toBeVisible();
  });

  test('a manager sets the approval limit, and every order then waits', async ({ page }) => {
    const owner = await provisionOwner('polimit');
    await makeProduct(owner, 'Salt');
    await makeSupplier(owner);
    await signInViaUi(page, owner);
    await page.goto('/purchases');

    await page.getByRole('button', { name: 'Approval limit' }).click();
    const dialog = page.getByRole('dialog', { name: 'Approval limit' });
    const amount = dialog.getByLabel(/Orders above this need approval/);
    await expect(amount).toHaveValue('5000.00');
    await amount.fill('0');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'New purchase order' }).click();
    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: 'Cape Wholesalers' });
    await addItem(page, 'Salt', 1, '1.00');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Waiting for approval').first()).toBeVisible();
  });

  test('can be cancelled once sent, with a reason, and then cannot be changed', async ({
    page,
  }) => {
    const owner = await provisionOwner('pocancel');
    await makeProduct(owner, 'Flour');
    await makeSupplier(owner);
    await signInViaUi(page, owner);
    await page.goto('/purchases/new');
    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: 'Cape Wholesalers' });
    await addItem(page, 'Flour', 10, '10.00');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    const number = (await page.getByRole('heading', { level: 1 }).textContent())?.trim();

    await page.getByRole('button', { name: 'Cancel order' }).click();
    const dialog = page.getByRole('dialog', { name: `Cancel ${number}` });
    await dialog.getByRole('button', { name: 'Cancel order' }).click();
    await expect(dialog).toContainText('Give a reason');
    await dialog.getByLabel('Why are you cancelling it?').fill('Supplier closed');
    await dialog.getByRole('button', { name: 'Cancel order' }).click();

    await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Supplier closed/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel order' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Submit' })).toHaveCount(0);
  });
});
