import { expect, test } from '@playwright/test';
import { openAccountMenu, signInViaUi } from './support/ui.js';
import { api, provisionOwner } from './support/users.js';

const asOwner = (owner, method, path, body) =>
  api(owner, method, path, { businessId: owner.businessId, body });

let counter = 0;

async function makeProduct(owner, name, { price = 5000, stock = 20, barcode } = {}) {
  const taxes = await asOwner(owner, 'GET', '/v1/tax-categories');
  const category = taxes.find((t) => t.treatment === 'standard');
  const created = await asOwner(owner, 'POST', '/v1/products', {
    name,
    taxCategoryId: category.id,
    sku: `OS-${++counter}-${name.replace(/\W+/g, '').toUpperCase().slice(0, 12)}`,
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

const dbName = (user, businessId) => `retailos-offline-${businessId}-${user.id}`;

/** What this browser holds: the catalogue and the queue of offline sales. */
async function readLocal(page, name) {
  return page.evaluate(
    (dbNameArg) =>
      new Promise((resolve) => {
        const request = indexedDB.open(dbNameArg);
        request.onerror = () => resolve(null);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('queue')) {
            db.close();
            resolve(null);
            return;
          }
          const tx = db.transaction(['catalogue', 'queue'], 'readonly');
          const items = tx.objectStore('catalogue').getAll();
          const queue = tx.objectStore('queue').getAll();
          tx.oncomplete = () => {
            db.close();
            resolve({ items: items.result, queue: queue.result });
          };
        };
      }),
    name,
  );
}

const search = (page) => page.getByLabel('Scan or search products');
const openCart = async (page, isMobile) => {
  if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
};

async function scan(page, code) {
  await search(page).fill(code);
  await search(page).press('Enter');
}

/** Opens the till online, waits for the catalogue to be kept on the device, then drops the connection. */
async function goOfflineAtTheTill(page, context, owner) {
  await signInViaUi(page, owner);
  await page.goto('/pos');
  // The till must have finished loading before the connection goes, or its code is missing.
  await expect(search(page)).toBeVisible();
  await expect(page.locator('.pos-tile').first()).toBeVisible();
  await expect
    .poll(async () => (await readLocal(page, dbName(owner, owner.businessId)))?.items.length ?? 0)
    .toBeGreaterThan(0);
  await context.setOffline(true);
  await expect(page.locator('.pos__banner')).toContainText('Offline: selling for cash only');
}

async function sellOneForCash(page, isMobile, code) {
  await scan(page, code);
  await openCart(page, isMobile);
  const cart = page.getByRole('complementary', { name: 'Current sale' });
  await expect(cart.getByText('Rooibos Tea')).toBeVisible();
  await cart.getByRole('button', { name: /Charge R/ }).click();
  const pay = page.getByRole('dialog', { name: 'Take cash (offline)' });
  await expect(pay).toContainText('Offline: cash only');
  await pay.getByRole('button', { name: /^Exact/ }).click();
  await pay.getByRole('button', { name: 'Keep sale on this device' }).click();
  const done = page.getByRole('dialog', { name: 'Sale kept on this device' });
  await expect(done).toContainText('Not on the server yet');
  await expect(done).toContainText(/OFF-[A-Z0-9]{4}-0001/);
  await done.getByRole('button', { name: 'New sale' }).click();
}

test.describe('offline cash sales', () => {
  test('sells for cash with no connection, keeps the sale, and sends it when the connection returns', async ({
    page,
    context,
    isMobile,
  }) => {
    const owner = await provisionOwner('offline-sale');
    await makeProduct(owner, 'Rooibos Tea', { barcode: '6001234567890' });
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    await goOfflineAtTheTill(page, context, owner);

    await sellOneForCash(page, isMobile, '6001234567890');

    // Only discounts, customers and parked sales are out of reach offline.
    await expect(page.locator('[data-online-only]').first()).toBeHidden();

    // The sale is safe on the device, as a waiting sale that sends only what was sold.
    await expect(page.locator('.sync-indicator').first()).toContainText(
      '1 offline sale waiting to send',
    );
    const local = await readLocal(page, dbName(owner, owner.businessId));
    expect(local.queue).toHaveLength(1);
    expect(local.queue[0]).toMatchObject({ status: 'LOCAL_PENDING', cashTenderedCents: 5000 });
    expect(local.queue[0].items).toEqual([{ variantId: expect.any(String), quantity: 1 }]);
    expect(local.queue[0].idempotencyKey).toMatch(/^off_/);

    // Signing out warns first, and staying keeps the person signed in.
    await openAccountMenu(page);
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    const warn = page.getByRole('dialog', { name: '1 offline sale not sent yet' });
    await expect(warn).toContainText('only on this device');
    await warn.getByRole('button', { name: 'Stay signed in' }).click();
    await expect(page).toHaveURL(/\/pos/);

    // Nothing reached the server while offline (the server was never asked).
    const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
    const before = await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}&pageSize=100`);
    expect(before.items).toHaveLength(0);

    // The connection returns: the sale is sent by itself.
    await context.setOffline(false);
    await expect(page.locator('.sync-indicator').first()).toBeHidden({ timeout: 30_000 });
    const after = await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}&pageSize=100`);
    expect(after.items).toHaveLength(1);
    expect(after.items[0]).toMatchObject({ totalCents: 5000, vatCents: 652 });
    expect(after.items[0].invoiceNumber).toMatch(/^INV-\d{6}$/);

    // The server took the stock, and the list on the device says it was sent.
    const stock = await asOwner(owner, 'GET', `/v1/stock?branchId=${branch.id}`);
    expect(stock.items[0].quantity).toBe(19);
    await page.goto('/offline-sales');
    const table = page.getByRole('table', { name: 'Sales made offline on this device' });
    await expect(table).toContainText('Sent');
    await expect(table).toContainText(/INV-\d{6}/);
    await expect(page.locator('main')).not.toContainText('null');
  });

  test('a sale the server refuses is kept with the reason, and can be tried again', async ({
    page,
    context,
    isMobile,
  }) => {
    const owner = await provisionOwner('offline-refused');
    await makeProduct(owner, 'Rooibos Tea', { barcode: '6001234567891' });
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    await goOfflineAtTheTill(page, context, owner);
    await sellOneForCash(page, isMobile, '6001234567891');

    // While the till was offline the branch got a register, and nobody opened it.
    const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
    const register = await asOwner(owner, 'POST', '/v1/registers', {
      branchId: branch.id,
      name: 'Front till',
    });

    await context.setOffline(false);
    await expect(page.locator('.sync-indicator').first()).toContainText(
      '1 offline sale needs attention',
      { timeout: 30_000 },
    );
    // Nothing was lost: it is still on the device, with the reason.
    const kept = await readLocal(page, dbName(owner, owner.businessId));
    expect(kept.queue[0]).toMatchObject({ status: 'REQUIRES_REVIEW' });
    expect(kept.queue[0].lastError).toMatch(/Open your register/);
    await page.goto('/offline-sales');
    const table = page.getByRole('table', { name: 'Sales made offline on this device' });
    await expect(table).toContainText('Needs attention');
    await expect(table).toContainText('Open your register');

    // Open the register, then try again: the sale goes through.
    await asOwner(owner, 'POST', '/v1/shifts', {
      registerId: register.id,
      openingFloatCents: 10000,
    });
    await table.getByRole('button', { name: 'Try again' }).click();
    await expect(table).toContainText('Sent', { timeout: 30_000 });
    await expect(table).toContainText(/INV-\d{6}/);
    const sales = await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}&pageSize=100`);
    expect(sales.items).toHaveLength(1);
  });

  test('a sale caught mid-send by a crash is recovered and recorded once', async ({
    page,
    context,
    isMobile,
  }) => {
    const owner = await provisionOwner('offline-crash');
    await makeProduct(owner, 'Rooibos Tea', { barcode: '6001234567892' });
    await asOwner(owner, 'PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 });
    await goOfflineAtTheTill(page, context, owner);
    await sellOneForCash(page, isMobile, '6001234567892');

    // The worst moment: the server received the sale, but the browser died before it heard
    // back. The device still shows it as being sent.
    const name = dbName(owner, owner.businessId);
    const record = (await readLocal(page, name)).queue[0];
    const branch = (await asOwner(owner, 'GET', '/v1/branches'))[0];
    const sent = await asOwner(owner, 'POST', '/v1/offline/sales', {
      idempotencyKey: record.idempotencyKey,
      branchId: record.branchId,
      snapshotId: record.snapshotId,
      soldAt: record.soldAt,
      deviceId: record.deviceId,
      localRef: record.localRef,
      items: record.items,
      cashTenderedCents: record.cashTenderedCents,
    });
    expect(sent.replayed).toBe(false);
    await page.evaluate(
      (dbNameArg) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open(dbNameArg);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('queue', 'readwrite');
            const store = tx.objectStore('queue');
            store.getAll().onsuccess = (event) => {
              for (const row of event.target.result) store.put({ ...row, status: 'SYNCING' });
            };
            tx.oncomplete = () => {
              db.close();
              resolve(true);
            };
          };
        }),
      name,
    );

    // The connection is back and the page is reloaded (the browser restarted).
    await context.setOffline(false);
    await page.reload();
    await expect(page.locator('.sync-indicator').first()).toBeHidden({ timeout: 30_000 });

    // It was sent again with the same key: the server answered with the sale it already had.
    const sales = await asOwner(owner, 'GET', `/v1/sales?branchId=${branch.id}&pageSize=100`);
    expect(sales.items).toHaveLength(1);
    expect(sales.items[0].invoiceNumber).toBe(sent.invoiceNumber);
    const stock = await asOwner(owner, 'GET', `/v1/stock?branchId=${branch.id}`);
    expect(stock.items[0].quantity).toBe(19);
    const after = (await readLocal(page, name)).queue[0];
    expect(after.status).toBe('SYNCED');
    expect(after.result.invoiceNumber).toBe(sent.invoiceNumber);
  });

  test('says plainly when the till is offline but cannot sell offline', async ({
    page,
    context,
  }) => {
    const owner = await provisionOwner('offline-notallowed');
    await makeProduct(owner, 'Rooibos Tea');
    await signInViaUi(page, owner);
    await page.goto('/pos');
    await expect(page.locator('.pos-tile').first()).toBeVisible();
    await context.setOffline(true);
    await expect(page.locator('.pos__banner')).toContainText('cannot sell offline');
    await context.setOffline(false);
  });

  test('the offline sales list fits a phone', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'a phone-only check');
    const owner = await provisionOwner('offline-phone');
    await signInViaUi(page, owner);
    await page.goto('/offline-sales');
    await expect(page.getByRole('heading', { name: 'Offline sales', level: 1 })).toBeVisible();
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
  });
});
