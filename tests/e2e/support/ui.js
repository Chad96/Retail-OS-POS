import { expect } from '@playwright/test';

/** Signs in through the real sign-in screen and waits for the app to load. */
export async function signInViaUi(page, { email, password }, { expectUrl = '/' } = {}) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(expectUrl);
}

export async function openAccountMenu(page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
}

export async function signOutViaUi(page) {
  await openAccountMenu(page);
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Opens a navigation link, using the drawer on phones and the sidebar on desktop. */
export async function navigateTo(page, linkName, { isMobile } = {}) {
  if (isMobile) {
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name: linkName }).click();
  } else {
    await page
      .getByRole('navigation', { name: 'Primary', exact: true })
      .getByRole('link', { name: linkName })
      .click();
  }
}
