import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { BACKEND_URL } from './support/stack.js';
import { signInViaUi } from './support/ui.js';
import { api, provisionOwner, provisionUser } from './support/users.js';

const picture = (width, height, type = 'png', colour = '#2266cc') => {
  const image = sharp({ create: { width, height, channels: 3, background: colour } });
  return type === 'jpeg' ? image.jpeg().toBuffer() : image.png().toBuffer();
};

async function makeProduct(owner, name) {
  const taxes = await api(owner, 'GET', '/v1/tax-categories', { businessId: owner.businessId });
  const standard = taxes.find((t) => t.treatment === 'standard');
  return api(owner, 'POST', '/v1/products', {
    businessId: owner.businessId,
    body: {
      name,
      taxCategoryId: standard.id,
      sku: name.replace(/\W+/g, '-').toUpperCase().slice(0, 30),
      sellingPriceCents: 4999,
    },
  });
}

/** True once an <img> has really loaded (not just been added to the page). */
const loaded = (locator) => locator.evaluate((img) => img.complete && img.naturalWidth > 0);

test.describe('product pictures', () => {
  test('an owner adds, replaces and removes a product picture', async ({ page }) => {
    const owner = await provisionOwner('pics');
    const { productId } = await makeProduct(owner, 'Rooibos tea');
    await signInViaUi(page, owner);
    await page.goto(`/products/${productId}`);

    // No picture yet: a placeholder, and an upload button.
    await expect(page.getByRole('img', { name: 'No picture for Rooibos tea' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove picture' })).toHaveCount(0);

    await page.getByLabel('Choose a picture for Rooibos tea').setInputFiles({
      name: 'tea.png',
      mimeType: 'image/png',
      buffer: await picture(1600, 1000),
    });
    await expect(page.getByText('Picture added')).toBeVisible();

    const image = page.getByRole('img', { name: 'Picture of Rooibos tea' });
    await expect(image).toBeVisible();
    await expect.poll(() => loaded(image)).toBe(true);
    // Large pictures are shrunk to fit 800 pixels.
    expect(await image.evaluate((img) => img.naturalWidth)).toBe(800);
    const firstSrc = await image.getAttribute('src');

    // It also appears in the product list.
    await page.goto('/products');
    const thumb = page.getByRole('row', { name: /Rooibos tea/ }).locator('img');
    await expect(thumb).toBeVisible();
    await expect.poll(() => loaded(thumb)).toBe(true);

    // Replace it.
    await page.goto(`/products/${productId}`);
    await expect(page.getByRole('button', { name: 'Replace picture' })).toBeVisible();
    await page.getByLabel('Choose a picture for Rooibos tea').setInputFiles({
      name: 'tea2.jpg',
      mimeType: 'image/jpeg',
      buffer: await picture(300, 500, 'jpeg', '#cc3333'),
    });
    await expect(page.getByText('Picture replaced')).toBeVisible();
    const replaced = page.getByRole('img', { name: 'Picture of Rooibos tea' });
    await expect.poll(() => loaded(replaced)).toBe(true);
    expect(await replaced.getAttribute('src')).not.toBe(firstSrc);
    expect(await replaced.evaluate((img) => [img.naturalWidth, img.naturalHeight])).toEqual([
      300, 500,
    ]);

    // Remove it.
    await page.getByRole('button', { name: 'Remove picture' }).click();
    await page
      .getByRole('alertdialog', { name: 'Remove this picture?' })
      .getByRole('button', { name: 'Remove picture' })
      .click();
    await expect(page.getByText('Picture removed')).toBeVisible();
    await expect(page.getByRole('img', { name: 'No picture for Rooibos tea' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload picture' })).toBeVisible();
  });

  test('pictures that are not acceptable are refused with a clear message', async ({ page }) => {
    const owner = await provisionOwner('badpics');
    const { productId } = await makeProduct(owner, 'Dish liquid');
    await signInViaUi(page, owner);
    await page.goto(`/products/${productId}`);
    const input = page.getByLabel('Choose a picture for Dish liquid');

    // The wrong kind of file is caught in the browser.
    await input.setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a picture'),
    });
    await expect(page.getByText('Choose a JPEG, PNG or WebP picture.')).toBeVisible();

    // So is one that is too large.
    await input.setInputFiles({
      name: 'huge.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
    });
    await expect(page.getByText('That picture is larger than 5 MB')).toBeVisible();

    // A file that merely claims to be a picture is caught by the server.
    await input.setInputFiles({
      name: 'fake.png',
      mimeType: 'image/png',
      buffer: Buffer.from('<html><script>alert(1)</script></html>'),
    });
    await expect(page.getByText(/could not be read as a picture/)).toBeVisible();

    // An SVG (which can carry scripts) is refused even though it is a real picture format.
    await input.setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>'),
    });
    await expect(page.getByText('Choose a JPEG, PNG or WebP picture')).toBeVisible();

    // None of it changed the product.
    await expect(page.getByRole('img', { name: 'No picture for Dish liquid' })).toBeVisible();
  });

  test('a cashier can see pictures but not change them', async ({ page }) => {
    const owner = await provisionOwner('picboss');
    const { productId } = await makeProduct(owner, 'Bath soap');
    // The picture goes in as the request body, so use fetch rather than the JSON helper.
    const response = await fetch(`${BACKEND_URL}/v1/products/${productId}/image`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'X-Business-Id': owner.businessId,
        'Content-Type': 'image/png',
      },
      body: await picture(400, 400),
    });
    expect(response.status).toBe(200);

    const cashier = await provisionUser('pictill');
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
    await page.goto(`/products/${productId}`);
    const image = page.getByRole('img', { name: 'Picture of Bath soap' });
    await expect(image).toBeVisible();
    await expect.poll(() => loaded(image)).toBe(true);
    await expect(page.getByRole('button', { name: 'Replace picture' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove picture' })).toHaveCount(0);
    await expect(page.getByLabel('Choose a picture for Bath soap')).toHaveCount(0);
  });

  test('the product page with a picture fits a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    const owner = await provisionOwner('picphone');
    const { productId } = await makeProduct(
      owner,
      'A product with a rather long name to test wrapping',
    );
    await signInViaUi(page, owner);
    await page.goto(`/products/${productId}`);
    await page.getByLabel(/Choose a picture for/).setInputFiles({
      name: 'wide.png',
      mimeType: 'image/png',
      buffer: await picture(2000, 400),
    });
    await expect(page.getByText('Picture added')).toBeVisible();
    const image = page.getByRole('img', { name: /Picture of/ });
    await expect.poll(() => loaded(image)).toBe(true);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
