import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

/** Creates a tracked product (optionally in a category) with stock in the given branch. */
async function makeStockedProduct(owner, name, { branchId, quantity = 10, categoryId } = {}) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const standard = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: standard.id,
    sku: name.replace(/\W+/g, '-').toUpperCase().slice(0, 30),
    sellingPriceCents: 2500,
    costPriceCents: 1000,
    trackStock: true,
    ...(categoryId ? { categoryId } : {}),
  });
  if (quantity > 0) {
    await asOwner(owner, 'POST', '/v1/stock/adjustments', {
      branchId,
      variantId: created.variantId,
      quantity,
      reason: 'stock_in',
    });
  }
  return created.variantId;
}

const branchesOf = async (owner) => {
  const list = await asOwner(owner, 'GET', '/v1/branches');
  return Object.fromEntries(list.map((branch) => [branch.code, branch]));
};

/** An owner with Main plus a second branch that sorts after it, so Main is the default. */
async function ownerWithTwoBranches(label) {
  const owner = await provisionOwner(label);
  await asOwner(owner, 'POST', '/v1/branches', { name: 'Zeta store', code: 'ZET' });
  return { owner, branches: await branchesOf(owner) };
}

async function switchBranch(page, name) {
  await page.locator('.branch-switcher').click();
  await page.getByRole('menuitemradio', { name }).click();
}

test.describe('transfers', () => {
  test('stock is sent, shows as in transit, and the other branch receives it short', async ({
    page,
  }) => {
    const { owner, branches } = await ownerWithTwoBranches('transfer');
    await makeStockedProduct(owner, 'Rooibos tea', { branchId: branches.MAIN.id, quantity: 10 });

    await signInViaUi(page, owner);
    await page.goto('/inventory/transfers');
    await expect(page.getByText('No transfers yet')).toBeVisible();

    // Send 4 of the 10.
    await page.getByRole('button', { name: 'New transfer' }).click();
    const dialog = page.getByRole('dialog', { name: 'New transfer' });
    await dialog.getByLabel('Send to').selectOption({ label: 'Zeta store' });
    await dialog.getByLabel('Find items to send').fill('Rooibos');
    await dialog.getByRole('button', { name: 'Add Rooibos tea' }).click();
    await dialog.getByLabel('Quantity of Rooibos tea').fill('20');
    await dialog.getByRole('button', { name: 'Send stock' }).click();
    await expect(dialog.getByText('Only 10 available.')).toBeVisible();
    await dialog.getByLabel('Quantity of Rooibos tea').fill('4');
    await dialog.getByLabel('Note (optional)').fill('Weekly restock');
    await dialog.getByRole('button', { name: 'Send stock' }).click();

    // The transfer page shows it in transit, and the stock has left Main.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Main branch to Zeta store' }),
    ).toBeVisible();
    await expect(page.getByText('Weekly restock')).toBeVisible();
    await expect(page.getByText('In transit', { exact: true })).toBeVisible();
    await expect(page.getByRole('row', { name: /Rooibos tea/ })).toContainText('4 each');
    const transferUrl = page.url();

    await page.goto('/inventory');
    await expect(page.getByRole('row', { name: /Rooibos tea/ })).toContainText('6 each');

    // The other branch confirms, and only 3 arrived.
    await switchBranch(page, 'Zeta store (ZET)');
    await page.goto(transferUrl);
    await page.getByRole('button', { name: 'Receive stock' }).click();
    const receive = page.getByRole('dialog', { name: 'Receive stock' });
    await receive.getByLabel('Received of Rooibos tea').fill('9');
    await receive.getByRole('button', { name: 'Confirm received' }).click();
    await expect(receive.getByText('Only 4 was sent.')).toBeVisible();
    await receive.getByLabel('Received of Rooibos tea').fill('3');
    await receive.getByRole('button', { name: 'Confirm received' }).click();

    await expect(page.getByText('Stock received')).toBeVisible();
    await expect(page.getByText('arrived short', { exact: false }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Receive stock' })).toHaveCount(0);

    await page.goto('/inventory');
    await expect(page.getByRole('row', { name: /Rooibos tea/ })).toContainText('3 each');

    // It can no longer be cancelled or received again, and shows in both lists.
    await page.goto('/inventory/transfers');
    await expect(page.getByRole('row', { name: /Main branch to Zeta store/ })).toContainText(
      'Incoming',
    );
    await expect(page.getByRole('row', { name: /Main branch to Zeta store/ })).toContainText(
      'Received',
    );
  });

  test('a transfer can be cancelled and the stock goes back', async ({ page }) => {
    const { owner, branches } = await ownerWithTwoBranches('cancel');
    const variantId = await makeStockedProduct(owner, 'Dish liquid', {
      branchId: branches.MAIN.id,
      quantity: 8,
    });
    const sent = await asOwner(owner, 'POST', '/v1/transfers', {
      fromBranchId: branches.MAIN.id,
      toBranchId: branches.ZET.id,
      items: [{ variantId, quantity: 5 }],
    });

    await signInViaUi(page, owner);
    await page.goto(`/inventory/transfers/${sent.id}`);
    await page.getByRole('button', { name: 'Cancel transfer' }).click();
    await page
      .getByRole('alertdialog', { name: 'Cancel this transfer?' })
      .getByRole('button', { name: 'Cancel transfer' })
      .click();
    await expect(page.getByText('Transfer cancelled')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Receive stock' })).toHaveCount(0);

    await page.goto('/inventory');
    await expect(page.getByRole('row', { name: /Dish liquid/ })).toContainText('8 each');
  });

  test('a cashier can look at transfers but not send, receive or cancel', async ({ page }) => {
    const { owner, branches } = await ownerWithTwoBranches('boss');
    const variantId = await makeStockedProduct(owner, 'Bath soap', {
      branchId: branches.MAIN.id,
    });
    const sent = await asOwner(owner, 'POST', '/v1/transfers', {
      fromBranchId: branches.MAIN.id,
      toBranchId: branches.ZET.id,
      items: [{ variantId, quantity: 2 }],
    });

    const cashier = await provisionUser('till');
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((role) => role.key === 'cashier').id,
      allBranches: true,
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/inventory/transfers');
    await expect(page.getByRole('row', { name: /Main branch to Zeta store/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New transfer' })).toHaveCount(0);

    await page.goto(`/inventory/transfers/${sent.id}`);
    await expect(page.getByRole('row', { name: /Bath soap/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Receive stock' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancel transfer' })).toHaveCount(0);
  });

  test('the transfer pages fit a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const { owner, branches } = await ownerWithTwoBranches('phone');
    const variantId = await makeStockedProduct(
      owner,
      'A product with a rather long name to test wrapping',
      { branchId: branches.MAIN.id },
    );
    const sent = await asOwner(owner, 'POST', '/v1/transfers', {
      fromBranchId: branches.MAIN.id,
      toBranchId: branches.ZET.id,
      note: 'A fairly long note about why this stock is moving between the two stores',
      items: [{ variantId, quantity: 2 }],
    });

    await signInViaUi(page, owner);
    for (const path of ['/inventory/transfers', `/inventory/transfers/${sent.id}`]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await expect(
        page.getByText(/rather long name|Main branch to Zeta store/).first(),
      ).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});

test.describe('stocktakes', () => {
  test('counts are entered, differences are applied, and uncounted items are left alone', async ({
    page,
  }) => {
    const owner = await provisionOwner('count');
    const branches = await branchesOf(owner);
    const category = await asOwner(owner, 'POST', '/v1/categories', { name: 'Shelf A' });
    const opts = { branchId: branches.MAIN.id, quantity: 10, categoryId: category.id };
    await makeStockedProduct(owner, 'Tea box', opts);
    await makeStockedProduct(owner, 'Coffee tin', opts);
    await makeStockedProduct(owner, 'Sugar bag', opts);

    await signInViaUi(page, owner);
    await page.goto('/inventory/stocktakes');
    await expect(page.getByText('No stocktakes yet')).toBeVisible();

    await page.getByRole('button', { name: 'Start stocktake' }).click();
    const start = page.getByRole('dialog', { name: 'Start a stocktake' });
    await start.getByLabel('Name').fill('Shelf A count');
    await start.getByLabel('What to count').selectOption({ label: 'Only Shelf A' });
    await start.getByRole('button', { name: 'Start counting' }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Shelf A count' })).toBeVisible();
    await expect(page.getByText('0 of 3 counted')).toBeVisible();

    // Count two of the three: one short, one exact.
    await page.getByLabel('Counted Coffee tin').fill('7');
    await page.getByLabel('Counted Coffee tin').press('Enter');
    await expect(page.getByRole('row', { name: /Coffee tin/ })).toContainText('−3');
    await page.getByLabel('Counted Sugar bag').fill('10');
    await page.getByLabel('Counted Sugar bag').press('Enter');
    await expect(page.getByText('2 of 3 counted - 1 with a difference')).toBeVisible();

    // Ambiguous input is refused, not guessed.
    await page.getByLabel('Counted Tea box').fill('1,500');
    await page.getByLabel('Counted Tea box').press('Enter');
    await expect(page.getByText(/could be read two ways/)).toBeVisible();
    await page.getByLabel('Counted Tea box').fill('');

    await page.getByLabel('Show').selectOption('uncounted');
    await expect(page.getByRole('row', { name: /Tea box/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Coffee tin/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Finish stocktake' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Finish this stocktake?' });
    await expect(confirm).toContainText('1 item has a difference');
    await expect(confirm).toContainText('1 item was not counted');
    await confirm.getByRole('button', { name: 'Finish and adjust stock' }).click();
    await expect(page.getByText('Stocktake completed')).toBeVisible();

    // Completed: read only, and only the difference was applied.
    await expect(page.getByLabel('Counted Coffee tin')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Finish stocktake' })).toHaveCount(0);
    await expect(
      page.getByText('3 of 3 counted').or(page.getByText('2 of 3 counted')),
    ).toBeVisible();

    await page.goto('/inventory');
    await expect(page.getByRole('row', { name: /Coffee tin/ })).toContainText('7 each');
    await expect(page.getByRole('row', { name: /Sugar bag/ })).toContainText('10 each');
    await expect(page.getByRole('row', { name: /Tea box/ })).toContainText('10 each');

    // The correction is in the item's history, linked to the stocktake.
    await page.getByRole('button', { name: 'History of Coffee tin' }).click();
    const history = page.getByRole('dialog', { name: 'Stock history' });
    await expect(history.getByRole('row', { name: /Stocktake/ })).toContainText('3');
    // It cannot be reversed on its own: it belongs to the stocktake.
    await history
      .getByRole('row', { name: /Stocktake/ })
      .getByRole('button', { name: 'Reverse' })
      .click();
    await page
      .getByRole('alertdialog', { name: 'Reverse this movement?' })
      .getByRole('button', { name: 'Reverse movement' })
      .click();
    await expect(page.getByText('belongs to a transfer or stocktake')).toBeVisible();
  });

  test('only one count can run at a time, and cancelling frees the branch', async ({ page }) => {
    const owner = await provisionOwner('onecount');
    const branches = await branchesOf(owner);
    await makeStockedProduct(owner, 'Notebook', { branchId: branches.MAIN.id });

    await signInViaUi(page, owner);
    await page.goto('/inventory/stocktakes');
    await page.getByRole('button', { name: 'Start stocktake' }).click();
    await page
      .getByRole('dialog', { name: 'Start a stocktake' })
      .getByRole('button', { name: 'Start counting' })
      .click();
    await expect(page.getByText('0 of 1 counted')).toBeVisible();
    const url = page.url();

    await page.goto('/inventory/stocktakes');
    await page.getByRole('button', { name: 'Start stocktake' }).click();
    const again = page.getByRole('dialog', { name: 'Start a stocktake' });
    await again.getByRole('button', { name: 'Start counting' }).click();
    await expect(again.getByRole('alert')).toContainText('already in progress');
    await again.getByRole('button', { name: 'Cancel' }).click();

    await page.goto(url);
    await page.getByRole('button', { name: 'Cancel stocktake' }).click();
    await page
      .getByRole('alertdialog', { name: 'Cancel this stocktake?' })
      .getByRole('button', { name: 'Cancel stocktake' })
      .click();
    await expect(page.getByText('Stocktake cancelled')).toBeVisible();
    await expect(page.getByLabel('Counted Notebook')).toHaveCount(0);

    await page.goto('/inventory/stocktakes');
    await page.getByRole('button', { name: 'Start stocktake' }).click();
    const fresh = page.getByRole('dialog', { name: 'Start a stocktake' });
    await fresh.getByRole('button', { name: 'Start counting' }).click();
    await expect(page.getByText('0 of 1 counted')).toBeVisible();
  });

  test('a cashier can look at a count but not enter or finish it', async ({ page }) => {
    const owner = await provisionOwner('countboss');
    const branches = await branchesOf(owner);
    await makeStockedProduct(owner, 'Pen box', { branchId: branches.MAIN.id });
    const take = await asOwner(owner, 'POST', '/v1/stocktakes', {
      branchId: branches.MAIN.id,
      name: 'Look only',
    });

    const cashier = await provisionUser('counttill');
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((role) => role.key === 'cashier').id,
      allBranches: true,
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/inventory/stocktakes');
    await expect(page.getByRole('row', { name: /Look only/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start stocktake' })).toHaveCount(0);

    await page.goto(`/inventory/stocktakes/${take.id}`);
    await expect(page.getByRole('row', { name: /Pen box/ })).toBeVisible();
    await expect(page.getByLabel('Counted Pen box')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Finish stocktake' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancel stocktake' })).toHaveCount(0);
  });

  test('the stocktake pages fit a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const owner = await provisionOwner('countphone');
    const branches = await branchesOf(owner);
    await makeStockedProduct(owner, 'A product with a rather long name to test wrapping', {
      branchId: branches.MAIN.id,
    });
    const take = await asOwner(owner, 'POST', '/v1/stocktakes', {
      branchId: branches.MAIN.id,
      name: 'A stocktake with a fairly long name to check wrapping on phones',
    });

    await signInViaUi(page, owner);
    for (const path of ['/inventory/stocktakes', `/inventory/stocktakes/${take.id}`]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await expect(page.getByText(/fairly long name/).first()).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});
