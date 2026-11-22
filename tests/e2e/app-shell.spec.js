import { expect, test } from '@playwright/test';
import { navigateTo, signInViaUi } from './support/ui.js';
import { provisionOwner } from './support/users.js';

test.describe('app shell', () => {
  test('loads the dashboard with the live system status', async ({ page }) => {
    const owner = await provisionOwner('shell');
    await signInViaUi(page, owner);

    await expect(page).toHaveTitle('Dashboard · RetailOS POS');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Online' }).first()).toBeVisible();
    await expect(page.getByText('Connected')).toBeVisible();
  });

  test('shows when the server cannot be reached', async ({ page }) => {
    const owner = await provisionOwner('offline');
    await signInViaUi(page, owner);

    await page.route('**/health', (route) => route.abort('connectionrefused'));
    await page.reload();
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
    const owner = await provisionOwner('nav');
    await signInViaUi(page, owner);

    await navigateTo(page, 'Products');

    await expect(page).toHaveURL('/products');
    await expect(page).toHaveTitle('Products · RetailOS POS');
    await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeFocused();
    await expect(
      page
        .getByRole('navigation', { name: 'Primary', exact: true })
        .getByRole('link', { name: 'Products' }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('No products yet')).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  });

  test('deep links, unknown addresses and missing screens render correctly', async ({ page }) => {
    const owner = await provisionOwner('links');
    await signInViaUi(page, owner);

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
    const owner = await provisionOwner('theme');
    await page.emulateMedia({ colorScheme: 'light' });
    await signInViaUi(page, owner);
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

  test('the theme also applies on the sign-in screen, before anyone is signed in', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('skip link moves focus to the main content', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Keyboard-only flow.');
    const owner = await provisionOwner('skip');
    await signInViaUi(page, owner);

    await page.reload();
    // Wait for the app to finish rendering before using the keyboard.
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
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
    const owner = await provisionOwner('drawer');
    await signInViaUi(page, owner);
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

test.describe('phone layout', () => {
  test.skip(({ isMobile }) => !isMobile, 'Mobile only.');

  test('no screen scrolls sideways', async ({ page }) => {
    const owner = await provisionOwner('sideways');
    await signInViaUi(page, owner);

    for (const path of ['/', '/employees', '/branches', '/settings?tab=business', '/pos']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      // Wait for the data tables to finish loading, they are the usual culprits.
      await expect(page.getByRole('progressbar')).toHaveCount(0);
      await page.waitForTimeout(500);

      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(scrollWidth, `${path} is wider than the screen`).toBeLessThanOrEqual(clientWidth);
    }
  });
});

test.describe('point of sale', () => {
  test('uses the cashier layout with an empty sale and a disabled charge button', async ({
    page,
    isMobile,
  }) => {
    const owner = await provisionOwner('till');
    await signInViaUi(page, owner);

    await page.goto('/pos');
    await expect(page).toHaveTitle('Point of Sale · RetailOS POS');
    await expect(page.getByRole('navigation', { name: 'Primary', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Scan or search products')).toBeFocused();
    // On a phone the sale is a sheet opened from the bar at the bottom.
    if (isMobile) await page.getByRole('button', { name: /View sale/ }).click();
    await expect(page.getByRole('complementary', { name: 'Current sale' })).toBeVisible();
    await expect(page.getByText('Cart is empty')).toBeVisible();
    await expect(page.getByText('Total', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Charge R/ })).toBeDisabled();
    if (isMobile) await page.getByRole('button', { name: 'Keep selling' }).click();
    // Cashiers can switch branch and sign out without leaving the till.
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();

    await page.getByRole('link', { name: 'Back office' }).click();
    await expect(page).toHaveURL('/');
  });
});

test('development-only routes are not shipped in production builds', async ({ page }) => {
  const owner = await provisionOwner('devroute');
  await signInViaUi(page, owner);
  await page.goto('/dev/components');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
});
