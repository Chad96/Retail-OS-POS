import { expect, test } from '@playwright/test';
import { signInViaUi, signOutViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

async function makeProduct(owner, name) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  return asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `OF-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}-${Math.floor(Math.random() * 1e5)}`,
    sellingPriceCents: 5000,
    costPriceCents: 2000,
    trackStock: true,
  });
}

const dbName = (user, businessId) => `retailos-offline-${businessId}-${user.id}`;

/** What this browser holds for offline use: null if there is no database. */
async function readLocal(page, name) {
  return page.evaluate(
    (dbNameArg) =>
      new Promise((resolve) => {
        const request = indexedDB.open(dbNameArg);
        request.onerror = () => resolve(null);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('catalogue')) {
            db.close();
            resolve(null);
            return;
          }
          const tx = db.transaction(['catalogue', 'meta'], 'readonly');
          const items = tx.objectStore('catalogue').getAll();
          const meta = tx.objectStore('meta').getAll();
          tx.oncomplete = () => {
            db.close();
            resolve({ items: items.result, meta: meta.result });
          };
        };
      }),
    name,
  );
}

const databaseNames = (page) =>
  page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));

test.describe('offline foundation', () => {
  test('an owner switches offline selling on and this device keeps the catalogue', async ({
    page,
  }) => {
    const owner = await provisionOwner('offline-owner');
    await makeProduct(owner, 'Rooibos Tea');
    await signInViaUi(page, owner);

    await page.goto('/settings?tab=offline');
    await expect(page.getByRole('heading', { name: 'Offline selling', level: 2 })).toBeVisible();
    // Off by default: nothing is kept on the device.
    await expect(page.getByText('nothing is kept on this device')).toBeVisible();
    expect(await databaseNames(page)).not.toContain(dbName(owner, owner.businessId));

    await page.getByLabel('Allow selling while offline').check({ force: true });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Offline selling is on', { exact: true })).toBeVisible();

    // The catalogue downloads by itself and the page says so.
    await expect(page.getByText('Up to date')).toBeVisible();
    await expect(page.getByText('Not guaranteed').or(page.getByText('Yes')).first()).toBeVisible();

    const local = await readLocal(page, dbName(owner, owner.businessId));
    expect(local.items.length).toBeGreaterThan(0);
    const tea = local.items.find((i) => i.name === 'Rooibos Tea');
    expect(tea.priceCents).toBe(5000);
    expect(tea.rateBps).toBe(1500);
    // Cost prices never reach the device.
    expect(JSON.stringify(local)).not.toMatch(/cost/i);
    expect(local.meta[0].value.businessId).toBe(owner.businessId);
    await expect(page.locator('main')).not.toContainText('null');
  });

  test('a failed download keeps the catalogue the device already has', async ({
    page,
    context,
  }) => {
    const owner = await provisionOwner('offline-fail');
    await makeProduct(owner, 'White Bread');
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    await signInViaUi(page, owner);
    await page.goto('/settings?tab=offline');
    await expect(page.getByText('Up to date')).toBeVisible();
    const before = await readLocal(page, dbName(owner, owner.businessId));
    expect(before.items.length).toBeGreaterThan(0);

    await context.setOffline(true);
    await page.getByRole('button', { name: 'Download again' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    const after = await readLocal(page, dbName(owner, owner.businessId));
    expect(after.items.length).toBe(before.items.length);
    await context.setOffline(false);
  });

  test('a cashier gets the catalogue but cannot change the setting', async ({ page }) => {
    const owner = await provisionOwner('offline-boss');
    await makeProduct(owner, 'Rooibos Tea');
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    const cashier = await provisionUser('offline-cashier', { fullName: 'Casey Cashier' });
    const roles = await asOwner(owner, 'GET', '/v1/roles');
    const invite = await asOwner(owner, 'POST', '/v1/invitations', {
      email: cashier.email,
      roleId: roles.find((r) => r.key === 'cashier').id,
      allBranches: true,
      branchIds: [],
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/settings?tab=offline');
    await expect(page.getByText('Up to date')).toBeVisible();
    await expect(page.getByLabel('Allow selling while offline')).toBeDisabled();
    await expect(page.getByText('Only the owner can switch offline selling')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
    const local = await readLocal(page, dbName(cashier, owner.businessId));
    expect(local.items.length).toBeGreaterThan(0);
  });

  test('signing out, removing, or switching offline selling off clears the device', async ({
    page,
  }) => {
    const owner = await provisionOwner('offline-clear');
    await makeProduct(owner, 'Rooibos Tea');
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    await signInViaUi(page, owner);
    await page.goto('/settings?tab=offline');
    await expect(page.getByText('Up to date')).toBeVisible();
    const name = dbName(owner, owner.businessId);

    // Remove from this device.
    await page.getByRole('button', { name: 'Remove from this device' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Not downloaded')).toBeVisible();
    expect((await readLocal(page, name)).items).toHaveLength(0);

    // Download again, then sign out: the database is deleted.
    await page.getByRole('button', { name: 'Download catalogue' }).click();
    await expect(page.getByText('Up to date')).toBeVisible();
    await signOutViaUi(page);
    await expect.poll(() => databaseNames(page)).not.toContain(name);

    // Sign back in and switch offline selling off: nothing stays on the device.
    await signInViaUi(page, owner);
    await page.goto('/settings?tab=offline');
    await expect(page.getByText('Up to date')).toBeVisible();
    await page.getByLabel('Allow selling while offline').uncheck({ force: true });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Offline selling is off', { exact: true })).toBeVisible();
    await expect(page.getByText('nothing is kept on this device')).toBeVisible();
    await expect.poll(() => databaseNames(page)).not.toContain(name);
  });
});
