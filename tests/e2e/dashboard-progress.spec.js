import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { provisionOwner } from './support/users.js';

test.describe('the dashboard build progress', () => {
  test('shows the phases that are built as complete and says what is not built yet', async ({
    page,
  }) => {
    const owner = await provisionOwner('progress');
    await signInViaUi(page, owner);
    await page.goto('/');

    const panel = page.getByRole('region', { name: 'Build progress' });
    await expect(panel).toContainText('10 of 12 phases complete');

    // Checkout and registers are built and merged.
    const checkout = panel.getByRole('listitem').filter({ hasText: 'Checkout' });
    await expect(checkout).toContainText('refunds');
    await expect(checkout).toContainText('Complete');
    const registers = panel.getByRole('listitem').filter({ hasText: 'Registers & cash' });
    await expect(registers).toContainText('Complete');
    // Purchasing is built, including receiving goods; customers are under way.
    const purchasing = panel.getByRole('listitem').filter({ hasText: 'Purchasing' });
    await expect(purchasing).toContainText('Complete');
    await expect(purchasing).toContainText('receiving goods');
    const customers = panel.getByRole('listitem').filter({ hasText: 'Customers & loyalty' });
    await expect(customers).toContainText('Complete');
    await expect(customers).toContainText('loyalty points and rewards');
    // Reports are built: sales and profit, stock value, VAT and register reconciliation.
    const reports = panel.getByRole('listitem').filter({ hasText: 'Reports' });
    await expect(reports).toContainText('Complete');
    await expect(reports).toContainText('register reconciliation');

    // Offline sync is built, including the manager's review of flagged sales.
    const sync = panel.getByRole('listitem').filter({ hasText: 'Offline sync' });
    await expect(sync).toContainText('Complete');
    await expect(sync).toContainText('manager review');

    // Hardware has not been started.
    const hardware = panel.getByRole('listitem').filter({ hasText: 'Hardware' });
    await expect(hardware).toContainText('Up next');
    await expect(hardware).not.toContainText('In progress');

    // The "Today" panel no longer says checkout is not live, and prints no stray "null".
    const today = page.getByRole('region', { name: 'Today' });
    await expect(today).not.toContainText('once checkout is live');
    // The owner sees real figures for the day.
    await expect(today).toContainText('Net sales');
    await expect(today).toContainText('Gross profit');
    await expect(page.locator('main')).not.toContainText('null');
  });
});
