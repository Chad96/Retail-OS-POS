import { expect, test } from '@playwright/test';
import { signInViaUi } from './support/ui.js';
import { provisionOwner, provisionUser } from './support/users.js';

/**
 * A second browser (a different person) with the same device profile as the
 * test's own project, e.g. a phone for the mobile project.
 */
async function newPersonBrowser(browser, testInfo) {
  const { baseURL, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor } =
    testInfo.project.use;
  return browser.newContext({
    baseURL,
    viewport,
    userAgent,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    serviceWorkers: 'block',
  });
}

async function inviteViaUi(page, { email, role = 'Cashier' }) {
  await page.goto('/employees');
  await page.getByRole('button', { name: 'Invite employee' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite an employee' });
  await dialog.getByLabel('Email address').fill(email);
  await dialog.getByLabel('Role').selectOption({ label: role });
  await dialog.getByRole('button', { name: 'Create invitation' }).click();
  await expect(dialog.getByText('Invitation created')).toBeVisible();
  const link = await dialog.getByLabel('Invitation link').inputValue();
  await dialog.getByRole('button', { name: 'Done' }).click();
  return link;
}

test.describe('inviting and managing employees', () => {
  test('an owner invites a cashier, who joins with limited access', async ({
    page,
    browser,
    isMobile,
  }, testInfo) => {
    const owner = await provisionOwner('boss');
    const cashier = await provisionUser('cashier', { fullName: 'Casey Cashier' });
    await signInViaUi(page, owner);

    // --- Owner creates the invitation --------------------------------------
    const link = await inviteViaUi(page, { email: cashier.email });
    expect(link).toMatch(/\/accept-invite#token=[\w-]{40,}$/);

    // --- The cashier follows the link in their own browser -----------------
    const context = await newPersonBrowser(browser, testInfo);
    const cashierPage = await context.newPage();
    await cashierPage.goto(link);
    await expect(
      cashierPage.getByRole('heading', { level: 1, name: 'You have been invited' }),
    ).toBeVisible();
    // The secret is scrubbed from the address bar straight away.
    expect(cashierPage.url()).not.toContain('token=');

    await cashierPage.getByRole('link', { name: 'I already have an account' }).click();
    await cashierPage.getByLabel('Email').fill(cashier.email);
    await cashierPage.getByLabel('Password').fill(cashier.password);
    await cashierPage.getByRole('button', { name: 'Sign in' }).click();

    await expect(cashierPage).toHaveURL('/accept-invite');
    await expect(
      cashierPage.getByRole('heading', { level: 1, name: 'Join the business' }),
    ).toBeVisible();
    await cashierPage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(cashierPage).toHaveURL('/');
    await expect(cashierPage.getByText(/a cashier at/)).toBeVisible();

    // --- The cashier only sees what a cashier should ------------------------
    if (!isMobile) {
      const nav = cashierPage.getByRole('navigation', { name: 'Primary', exact: true });
      await expect(nav.getByRole('link', { name: 'Branches' })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Employees' })).toHaveCount(0);
    }
    await cashierPage.goto('/employees');
    await expect(
      cashierPage.getByRole('heading', { level: 1, name: /do not have access/ }),
    ).toBeVisible();

    await cashierPage.goto('/branches');
    await expect(cashierPage.getByRole('heading', { level: 1, name: 'Branches' })).toBeVisible();
    await expect(cashierPage.getByRole('button', { name: 'Add branch' })).toHaveCount(0);

    // --- The owner now sees the new colleague, then disables them -----------
    await page.goto('/employees');
    const row = page.getByRole('row', { name: /Casey Cashier/ });
    await expect(row).toContainText('Cashier');
    await expect(row).toContainText('Active');

    await row.getByRole('button', { name: /Edit Casey Cashier/ }).click();
    const drawer = page.getByRole('dialog', { name: 'Casey Cashier' });
    await drawer.getByText('Disabled', { exact: true }).click();
    await drawer.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Changes saved')).toBeVisible();
    await expect(row).toContainText('Disabled');

    // --- ...and the cashier is cut off on their next request ----------------
    await cashierPage.reload();
    await expect(cashierPage).toHaveURL('/onboarding');
    await context.close();
  });

  test('an invitation only works for the person it was sent to, and only once', async ({
    page,
    browser,
  }, testInfo) => {
    const owner = await provisionOwner('careful');
    const intended = await provisionUser('intended');
    const stranger = await provisionUser('stranger');
    await signInViaUi(page, owner);
    const link = await inviteViaUi(page, { email: intended.email });

    // A different signed-in person cannot use it.
    const strangerContext = await newPersonBrowser(browser, testInfo);
    const strangerPage = await strangerContext.newPage();
    await signInViaUi(strangerPage, stranger, { expectUrl: '/onboarding' });
    await strangerPage.goto(link);
    await strangerPage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(strangerPage.getByRole('alert')).toContainText('Could not accept this invitation');
    await expect(strangerPage).toHaveURL('/accept-invite');
    await strangerContext.close();

    // The intended person can...
    const intendedContext = await newPersonBrowser(browser, testInfo);
    const intendedPage = await intendedContext.newPage();
    await signInViaUi(intendedPage, intended, { expectUrl: '/onboarding' });
    await intendedPage.goto(link);
    await intendedPage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(intendedPage).toHaveURL('/');

    // ...but the same link cannot be used again, even by them.
    const again = await newPersonBrowser(browser, testInfo);
    const againPage = await again.newPage();
    await signInViaUi(againPage, intended);
    await againPage.goto(link);
    await againPage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(againPage.getByRole('alert')).toContainText('Could not accept this invitation');
    await intendedContext.close();
    await again.close();
  });

  test('an owner can cancel a pending invitation', async ({ page, browser }, testInfo) => {
    const owner = await provisionOwner('canceller');
    const invitee = await provisionUser('cancelled');
    await signInViaUi(page, owner);
    const link = await inviteViaUi(page, { email: invitee.email });

    await page.getByRole('tab', { name: /Invitations/ }).click();
    const row = page.getByRole('row', { name: new RegExp(invitee.email) });
    await expect(row).toContainText('Pending');
    await row.getByRole('button', { name: /Cancel invitation for/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel invitation' }).click();
    await expect(page.getByText('No pending invitations')).toBeVisible();

    const context = await newPersonBrowser(browser, testInfo);
    const inviteePage = await context.newPage();
    await signInViaUi(inviteePage, invitee, { expectUrl: '/onboarding' });
    await inviteePage.goto(link);
    await inviteePage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(inviteePage.getByRole('alert')).toContainText('Could not accept this invitation');
    await context.close();
  });

  test('owners cannot lock themselves out', async ({ page }) => {
    const owner = await provisionOwner('solo');
    await signInViaUi(page, owner);
    await page.goto('/employees');

    await page.getByRole('button', { name: /Edit/ }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText('You cannot change your own role or status')).toBeVisible();
    await expect(drawer.getByLabel('Role')).toBeDisabled();
    await expect(drawer.getByLabel('Disabled')).toBeDisabled();
  });

  test('shows employees only to people allowed to see them', async ({ page }) => {
    const owner = await provisionOwner('viewer');
    await signInViaUi(page, owner);
    await page.goto('/employees');
    await expect(page.getByRole('heading', { level: 1, name: 'Employees' })).toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(owner.email) })).toContainText('Owner');
    await expect(page.getByRole('button', { name: 'Invite employee' })).toBeVisible();
  });

  test('keeps businesses apart: one owner never sees another business’s staff', async ({
    page,
  }) => {
    const alpha = await provisionOwner('alpha');
    const bravo = await provisionOwner('bravo');
    await signInViaUi(page, alpha);
    await page.goto('/employees');
    await expect(page.getByText(alpha.email)).toBeVisible();
    await expect(page.getByText(bravo.email)).toHaveCount(0);
  });
});
