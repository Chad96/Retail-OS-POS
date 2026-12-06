import { describe, expect, it, vi } from 'vitest';
import { createUserMenu, initialsOf } from './user-menu.js';

describe('initialsOf()', () => {
  it.each([
    ['Ann Lee', 'AL'],
    ['ann', 'A'],
    ['  mary   jane  watson ', 'MW'],
    ['', '?'],
    ['   ', '?'],
    ['élodie dupont', 'ÉD'],
  ])('%j -> %s', (name, expected) => {
    expect(initialsOf(name)).toBe(expected);
  });
});

describe('user menu', () => {
  function setup({ memberships = 1, offline = undefined } = {}) {
    const list = [
      { businessId: 'b1', businessName: 'Alpha', role: { key: 'owner', name: 'Owner' } },
      { businessId: 'b2', businessName: 'Bravo', role: { key: 'cashier', name: 'Cashier' } },
    ].slice(0, memberships);
    const workspace = {
      getState: () => ({
        profile: { fullName: 'Ann Lee', email: 'ann@example.test' },
        memberships: list,
        activeBusinessId: 'b1',
      }),
      getActiveMembership: () => list[0],
      subscribe: () => () => {},
      setActiveBusiness: vi.fn(async () => {}),
    };
    const auth = {
      getState: () => ({ user: { fullName: 'Ann Lee', email: 'ann@example.test' } }),
      subscribe: () => () => {},
      signOut: vi.fn(async () => {}),
    };
    const router = { navigate: vi.fn(async () => {}), reload: vi.fn(async () => {}) };
    const menu = createUserMenu({
      auth: /** @type {any} */ (auth),
      workspace: /** @type {any} */ (workspace),
      router: /** @type {any} */ (router),
      offline: /** @type {any} */ (offline),
    });
    document.body.append(menu.el);
    const trigger = menu.el.querySelector('button');
    return { menu, trigger, auth, router, workspace };
  }

  it('shows initials, who you are and your role, and can sign out', () => {
    const { trigger, auth } = setup();
    expect(trigger.textContent).toBe('AL');
    trigger.click();
    const text = document.body.textContent;
    expect(text).toContain('Ann Lee');
    expect(text).toContain('ann@example.test');
    expect(text).toContain('Owner at Alpha');
    expect(text).not.toContain('Switch business'); // only one business

    [...document.querySelectorAll('[role="menuitem"]')]
      .find((i) => i.textContent === 'Sign out')
      .click();
    expect(auth.signOut).toHaveBeenCalledOnce();
    document.body.replaceChildren();
  });

  it('does not sign out straight away while offline sales have not been sent', async () => {
    const offline = {
      getState: () => ({ queue: { unsynced: 2 } }),
      syncNow: vi.fn(async () => {}),
    };
    const { trigger, auth } = setup({ offline });
    trigger.click();
    [...document.querySelectorAll('[role="menuitem"]')]
      .find((i) => i.textContent === 'Sign out')
      .click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('2 offline sales not sent yet');
    expect(document.body.textContent).toContain('Stay signed in');
    document.body.replaceChildren();
  });

  it('signs out at once when every offline sale has been sent', () => {
    const offline = { getState: () => ({ queue: { unsynced: 0 } }) };
    const { trigger, auth } = setup({ offline });
    trigger.click();
    [...document.querySelectorAll('[role="menuitem"]')]
      .find((i) => i.textContent === 'Sign out')
      .click();
    expect(auth.signOut).toHaveBeenCalledOnce();
    document.body.replaceChildren();
  });

  it('lets people with several businesses switch between them', async () => {
    const { trigger, workspace, router } = setup({ memberships: 2 });
    trigger.click();
    expect(document.body.textContent).toContain('Switch business');
    const radios = [...document.querySelectorAll('[role="menuitemradio"]')];
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false']);

    radios[1].click();
    await vi.waitFor(() => expect(router.reload).toHaveBeenCalled());
    expect(workspace.setActiveBusiness).toHaveBeenCalledWith('b2');
    document.body.replaceChildren();
  });
});
