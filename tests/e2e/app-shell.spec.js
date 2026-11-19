import { expect, test } from '@playwright/test';

/** Stub the backend health endpoint (the API server is not started for e2e). */
async function stubHealth(page, { ok = true } = {}) {
  await page.route('**/health', (route) =>
    ok
      ? route.fulfill({
          json: { status: 'ok', uptimeSeconds: 120, timestamp: new Date().toISOString() },
        })
      : route.abort('connectionrefused'),
  );
}

test.describe('app shell', () => {
  test('loads the dashboard with live system status', async ({ page }) => {
    await stubHealth(page);
    await page.goto('/');
    await expect(page).toHaveTitle('Dashboard · RetailOS POS');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Online' }).first()).toBeVisible();
  });

  test('shows when the server is unreachable', async ({ page }) => {
    await stubHealth(page, { ok: false });
    await page.goto('/');
    await expect(page.getByText('Server unreachable').first()).toBeVisible();
  });

  test('client-side navigation updates the URL, title, active link and focus', async ({
    page,
    isMobile,
  }) => {
    test.skip(
      isMobile,
      'Sidebar navigation is desktop-only; mobile uses the drawer (tested below).',
    );
    await stubHealth(page);
    await page.goto('/');

    const primary = page.getByRole('navigation', { name: 'Primary', exact: true });
    await primary.getByRole('link', { name: 'Products' }).click();

    await expect(page).toHaveURL('/products');
    await expect(page).toHaveTitle('Products · RetailOS POS');
    const heading = page.getByRole('heading', { level: 1, name: 'Products' });
    await expect(heading).toBeFocused();
    await expect(primary.getByRole('link', { name: 'Products' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByText('Arrives in Phase 3')).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  });

  test('deep links and unknown URLs render correctly', async ({ page }) => {
    await stubHealth(page);
    await page.goto('/settings?tab=hardware');
    await expect(page.getByRole('tab', { name: 'Hardware' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await page.goto('/definitely-not-a-page');
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Go to dashboard' }).click();
    await expect(page).toHaveURL('/');
  });

  test('theme choice applies immediately and persists across reloads', async ({ page }) => {
    await stubHealth(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.getByRole('button', { name: 'Change theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.goto('/settings');
    await page.getByText('Match device').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('skip link moves focus to the main content', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Keyboard-only flow.');
    await stubHealth(page);
    await page.goto('/');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });
});

test.describe('mobile navigation', () => {
  test.skip(({ isMobile }) => !isMobile, 'Mobile only.');

  test('menu opens a drawer that closes after navigating', async ({ page }) => {
    await stubHealth(page);
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Primary', exact: true })).toBeHidden();

    await page.getByRole('button', { name: 'Open navigation' }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: 'Inventory' }).click();

    await expect(page).toHaveURL('/inventory');
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Inventory' })).toBeVisible();
  });
});

test.describe('point of sale', () => {
  test('uses the cashier layout with totals and a (disabled) pay action', async ({ page }) => {
    await stubHealth(page);
    await page.goto('/pos');
    await expect(page).toHaveTitle('Point of Sale · RetailOS POS');
    await expect(page.getByRole('navigation', { name: 'Primary', exact: true })).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Current sale' })).toBeVisible();
    await expect(page.getByText('Total', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Charge R/ })).toBeDisabled();

    await page.getByRole('link', { name: 'Back office' }).click();
    await expect(page).toHaveURL('/');
  });
});

test('development-only routes are not shipped in production builds', async ({ page }) => {
  await stubHealth(page);
  await page.goto('/dev/components');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
});
