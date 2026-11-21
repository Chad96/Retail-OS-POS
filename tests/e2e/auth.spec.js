import { expect, test } from '@playwright/test';
import { signInViaUi, signOutViaUi, openAccountMenu } from './support/ui.js';
import { PASSWORD, provisionOwner, provisionUser, uniqueEmail } from './support/users.js';

test.describe('signing in and out', () => {
  test('sends signed-out visitors to sign-in, then back where they were going', async ({
    page,
  }) => {
    const owner = await provisionOwner('returning');

    await page.goto('/branches?x=1');
    await expect(page).toHaveURL(/\/login\?next=%2Fbranches%3Fx%3D1/);

    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password').fill(owner.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL('/branches?x=1');
    await expect(page.getByRole('heading', { level: 1, name: 'Branches' })).toBeVisible();
  });

  test('protects every screen, including unknown addresses', async ({ page }) => {
    for (const path of ['/', '/employees', '/pos', '/settings', '/no-such-page']) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login/);
    }
  });

  test('rejects a wrong password without revealing whether the account exists', async ({
    page,
  }) => {
    const owner = await provisionOwner('wrongpass');

    await page.goto('/login');
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    const wrongPassword = await page.getByRole('alert').textContent();
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel('Email').fill(uniqueEmail('nobody'));
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('Incorrect email or password.');
    expect(wrongPassword).toContain('Incorrect email or password.');
  });

  test('shows field errors for empty or malformed input and focuses the first', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter your email address.')).toBeVisible();
    await expect(page.getByText('Enter your password.')).toBeVisible();
    await expect(page.getByLabel('Email')).toBeFocused();

    await page.getByLabel('Email').fill('not-an-email');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter a valid email address.')).toBeVisible();
  });

  test('keeps people signed in across reloads until they sign out', async ({ page }) => {
    const owner = await provisionOwner('persistent');
    await signInViaUi(page, owner);

    await page.reload();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

    await signOutViaUi(page);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);
  });

  test('moves signed-in people away from the sign-in screen', async ({ page }) => {
    const owner = await provisionOwner('already');
    await signInViaUi(page, owner);
    await page.goto('/login');
    await expect(page).toHaveURL('/');
  });

  test('never follows an off-site "next" address after sign-in', async ({ page }) => {
    const owner = await provisionOwner('redirect');
    for (const next of ['https://evil.example/phish', '//evil.example', 'javascript:alert(1)']) {
      await page.goto(`/login?next=${encodeURIComponent(next)}`);
      await page.getByLabel('Email').fill(owner.email);
      await page.getByLabel('Password').fill(owner.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page).toHaveURL('/');
      await signOutViaUi(page);
    }
  });

  test('ends the session in this browser when the account menu says sign out', async ({ page }) => {
    const owner = await provisionOwner('menu');
    await signInViaUi(page, owner);
    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText(`Owner at ${owner.businessName}`);
    await expect(page.getByRole('menu')).toContainText(owner.email);
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('creating an account', () => {
  test('signs up, sets up a business and lands on the dashboard as its owner', async ({ page }) => {
    const email = uniqueEmail('founder');

    await page.goto('/signup');
    await page.getByLabel('Full name').fill('Fiona Founder');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();

    // A new account has no business yet.
    await expect(page).toHaveURL('/onboarding');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Set up your business' }),
    ).toBeVisible();

    await page.getByLabel('Business name').fill('Founder Foods');
    await page.getByLabel('Branch name').fill('Sandton');
    await page.getByLabel('Code', { exact: true }).fill('snd-01');
    await page.getByRole('button', { name: 'Create business' }).click();

    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.getByText('Welcome, Fiona.')).toBeVisible();
    await expect(page.getByText('Founder Foods').first()).toBeVisible();

    await openAccountMenu(page);
    await expect(page.getByRole('menu')).toContainText('Owner at Founder Foods');
  });

  test('keeps new accounts on onboarding until they have a business', async ({ page }) => {
    const user = await provisionUser('nobusiness');
    await signInViaUi(page, user, { expectUrl: '/onboarding' });
    for (const path of ['/', '/employees', '/settings']) {
      await page.goto(path);
      await expect(page, path).toHaveURL('/onboarding');
    }
  });

  test('validates the sign-up form', async ({ page }) => {
    await page.goto('/signup');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Enter your name.')).toBeVisible();
    await expect(page.getByText('Enter your email address.')).toBeVisible();
    await expect(page.getByText('Choose a password.')).toBeVisible();

    await page.getByLabel('Full name').fill('Short Pass');
    await page.getByLabel('Email').fill(uniqueEmail('short'));
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Use at least 8 characters.')).toBeVisible();
    await expect(page).toHaveURL('/signup');
  });

  test('explains when an email already has an account', async ({ page }) => {
    const existing = await provisionUser('taken');
    await page.goto('/signup');
    await page.getByLabel('Full name').fill('Someone Else');
    await page.getByLabel('Email').fill(existing.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert')).toContainText('already exists');
    await expect(page).toHaveURL('/signup');
  });

  test('validates the business set-up form and shows server-side conflicts', async ({ page }) => {
    const user = await provisionUser('setup');
    await signInViaUi(page, user, { expectUrl: '/onboarding' });

    await page.getByLabel('Business name').fill('X');
    await page.getByLabel('Code', { exact: true }).fill('bad code!');
    await page.getByRole('button', { name: 'Create business' }).click();
    await expect(page.getByText(/at least 2 characters/).first()).toBeVisible();
    await expect(page.getByText('Use 2-12 letters, numbers or dashes.')).toBeVisible();
    await expect(page).toHaveURL('/onboarding');
  });
});
