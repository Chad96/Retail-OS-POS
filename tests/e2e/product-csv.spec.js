import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const HEADER =
  'Name,SKU,Variant,Category,VAT category,Unit,Track stock,Price (incl. VAT),Cost price,Barcodes';

const csvFile = (name, text) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text, 'utf8'),
});

async function makeProduct(owner, name, sku) {
  const taxes = await api(owner, 'GET', '/v1/tax-categories', { businessId: owner.businessId });
  const standard = taxes.find((t) => t.treatment === 'standard');
  return api(owner, 'POST', '/v1/products', {
    businessId: owner.businessId,
    body: {
      name,
      taxCategoryId: standard.id,
      sku,
      sellingPriceCents: 4999,
      costPriceCents: 3000,
      barcodes: ['6001234567890'],
    },
  });
}

test.describe('product CSV', () => {
  test('an owner exports the catalogue as a file Excel can open', async ({ page }) => {
    const owner = await provisionOwner('csvexport');
    await makeProduct(owner, 'Rooibos tea 80s', 'TEA-80');
    await signInViaUi(page, owner);
    await page.goto('/products');
    await expect(page.getByRole('row', { name: /Rooibos tea 80s/ })).toBeVisible();

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^products-\d{4}-\d{2}-\d{2}\.csv$/);
    const text = await readFile(await file.path(), 'utf8');

    expect(text.charCodeAt(0)).toBe(0xfeff); // byte-order mark, so Excel reads it as UTF-8
    expect(text).toContain(HEADER);
    expect(text).toContain(
      'Rooibos tea 80s,TEA-80,,,Standard rate,each,yes,49.99,30.00,6001234567890',
    );
    await expect(page.getByText('Export ready')).toBeVisible();
  });

  test('a file is previewed first, then imported, and the products appear', async ({ page }) => {
    const owner = await provisionOwner('csvimport');
    await signInViaUi(page, owner);
    await page.goto('/products');
    await expect(page.getByText('No products yet')).toBeVisible();

    await page.getByRole('button', { name: 'Import CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import products' });
    await expect(dialog.getByRole('button', { name: 'Import products' })).toBeDisabled();

    // A South African style file: semicolons and comma decimals.
    await dialog
      .getByLabel('CSV file')
      .setInputFiles(
        csvFile(
          'products.csv',
          [
            HEADER.replaceAll(',', ';'),
            'Rooibos tea 80s;TEA-80;;Drinks;Standard rate;each;yes;49,99;30,00;6001234567890',
            'Maize meal 5kg;MAIZE-5;;Groceries;Zero-rated;pack;no;69,99;;',
          ].join('\r\n'),
        ),
      );
    // Importing is not possible until the file has been previewed.
    await expect(dialog.getByRole('button', { name: 'Import products' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(dialog.getByRole('status')).toContainText('2 to create');
    await expect(dialog.getByRole('status')).toContainText('2 new categories');
    await expect(dialog.getByRole('status')).toContainText('Nothing has been saved yet');

    // Nothing was saved by the preview.
    const before = await api(owner, 'GET', '/v1/products', { businessId: owner.businessId });
    expect(before.total).toBe(0);

    await dialog.getByRole('button', { name: 'Import products' }).click();
    await expect(page.getByText('Products imported')).toBeVisible();
    await expect(page.getByRole('row', { name: /Rooibos tea 80s/ })).toContainText('R 49,99');
    await expect(page.getByRole('row', { name: /Maize meal 5kg/ })).toContainText('Zero-rated');
  });

  test('a bad file lists every problem with its line and imports nothing', async ({ page }) => {
    const owner = await provisionOwner('csvbad');
    await signInViaUi(page, owner);
    await page.goto('/products');

    await page.getByRole('button', { name: 'Import CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import products' });
    await dialog
      .getByLabel('CSV file')
      .setInputFiles(
        csvFile(
          'bad.csv',
          [HEADER, ',BAD SKU!,,,,pallet,maybe,"12,500",,', 'Fine,OK-1,,,,each,yes,10,,'].join('\n'),
        ),
      );
    await dialog.getByRole('button', { name: 'Preview' }).click();

    const problems = dialog.getByRole('alert');
    await expect(problems).toContainText('Nothing was imported');
    await expect(problems).toContainText('Line 2: Name is empty');
    await expect(problems).toContainText('Unit "pallet"');
    await expect(problems).toContainText('Price: That amount is unclear');
    await expect(dialog.getByRole('button', { name: 'Import products' })).toBeDisabled();

    const list = await api(owner, 'GET', '/v1/products', { businessId: owner.businessId });
    expect(list.total).toBe(0);
  });

  test('changing the file or the option asks for a new preview', async ({ page }) => {
    const owner = await provisionOwner('csvrepeat');
    await signInViaUi(page, owner);
    await page.goto('/products');

    await page.getByRole('button', { name: 'Import CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import products' });
    await dialog
      .getByLabel('CSV file')
      .setInputFiles(csvFile('one.csv', [HEADER, 'One,ONE-1,,,,each,yes,10,,'].join('\n')));
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(dialog.getByRole('status')).toContainText('1 to create');
    await expect(dialog.getByRole('button', { name: 'Import products' })).toBeEnabled();

    await dialog.getByText('Update products that already exist').click();
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Import products' })).toBeDisabled();
  });

  test('exporting then importing the same file updates in place', async ({ page }) => {
    const owner = await provisionOwner('csvround');
    await makeProduct(owner, 'Round trip', 'ROUND-1');
    await signInViaUi(page, owner);
    await page.goto('/products');
    await expect(page.getByRole('row', { name: /Round trip/ })).toBeVisible();

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const text = await readFile(await (await download).path(), 'utf8');

    await page.getByRole('button', { name: 'Import CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import products' });
    await dialog.getByLabel('CSV file').setInputFiles(csvFile('again.csv', text));
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(dialog.getByRole('status')).toContainText('0 to create, 1 to update');
  });

  test('a cashier can export but not import, and gets no cost column', async ({ page }) => {
    const owner = await provisionOwner('csvboss');
    await makeProduct(owner, 'Costly item', 'COST-1');

    const cashier = await provisionUser('csvtill');
    const roles = await api(owner, 'GET', '/v1/roles', { businessId: owner.businessId });
    const invite = await api(owner, 'POST', '/v1/invitations', {
      businessId: owner.businessId,
      body: {
        email: cashier.email,
        roleId: roles.find((role) => role.key === 'cashier').id,
        allBranches: true,
      },
    });
    await api(cashier, 'POST', '/v1/invitations/accept', { body: { token: invite.token } });

    await signInViaUi(page, cashier);
    await page.goto('/products');
    await expect(page.getByRole('row', { name: /Costly item/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import CSV' })).toHaveCount(0);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const text = await readFile(await (await download).path(), 'utf8');
    expect(text).toContain('Costly item');
    expect(text).not.toContain('Cost price');
    expect(text).not.toContain('30.00');
  });

  test('the import dialog fits a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const owner = await provisionOwner('csvphone');
    await signInViaUi(page, owner);
    await page.goto('/products');

    await page.getByRole('button', { name: 'Import CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import products' });
    await dialog
      .getByLabel('CSV file')
      .setInputFiles(csvFile('bad.csv', [HEADER, ',X,,,,each,yes,abc,,'].join('\n')));
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Line 2');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const box = await dialog.boundingBox();
    expect(box && box.width).toBeLessThanOrEqual(375);
  });
});
