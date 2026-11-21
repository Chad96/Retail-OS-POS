import { describe, expect, it, vi } from 'vitest';
import { createWorkspaceStore } from './workspace-store.js';

const membership = (id, name, permissions = ['business.view'], role = 'owner') => ({
  businessId: id,
  businessName: name,
  role: { id: `role-${id}`, key: role, name: role },
  permissions,
  allBranches: true,
  branchIds: [],
});

const branch = (id, name, isActive = true) => ({
  id,
  name,
  code: name.slice(0, 3).toUpperCase(),
  address: null,
  phone: null,
  isActive,
});

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { get: (key) => data.get(key), set: (key, value) => data.set(key, value), data };
}

function setup({ memberships, branches = [], storage = memoryStorage() } = {}) {
  const api = {
    getMe: vi.fn(async () => ({
      user: { id: 'u1', email: 'ann@example.test', fullName: 'Ann Lee' },
      memberships: memberships ?? [membership('b1', 'Alpha')],
    })),
    listBranches: vi.fn(async () => branches),
  };
  return { api, storage, store: createWorkspaceStore({ api, storage }) };
}

describe('workspace store', () => {
  it('loads the profile, memberships and branches, and picks the first business', async () => {
    const { store } = setup({ branches: [branch('br1', 'Main'), branch('br2', 'Closed', false)] });
    await store.load();
    const state = store.getState();
    expect(state.status).toBe('ready');
    expect(state.profile).toMatchObject({ fullName: 'Ann Lee' });
    expect(state.activeBusinessId).toBe('b1');
    expect(state.branches.map((b) => b.id)).toEqual(['br1']); // inactive branches are dropped
    expect(state.activeBranchId).toBe('br1');
  });

  it('remembers the chosen business and ignores a stale or foreign stored id', async () => {
    const memberships = [membership('b1', 'Alpha'), membership('b2', 'Bravo')];
    const remembered = setup({ memberships, storage: memoryStorage({ 'active-business': 'b2' }) });
    await remembered.store.load();
    expect(remembered.store.getState().activeBusinessId).toBe('b2');

    const stale = setup({ memberships, storage: memoryStorage({ 'active-business': 'gone' }) });
    await stale.store.load();
    expect(stale.store.getState().activeBusinessId).toBe('b1');
  });

  it('switches business, reloads that business’s branches and refuses unknown ids', async () => {
    const { store, api, storage } = setup({
      memberships: [membership('b1', 'Alpha'), membership('b2', 'Bravo')],
      branches: [branch('br1', 'Main')],
    });
    await store.load();

    await store.setActiveBusiness('b2');
    expect(store.getState().activeBusinessId).toBe('b2');
    expect(storage.data.get('active-business')).toBe('b2');
    expect(api.listBranches).toHaveBeenCalledTimes(2);

    await store.setActiveBusiness('not-mine');
    expect(store.getState().activeBusinessId).toBe('b2');
  });

  it('remembers the active branch per business and only accepts known branches', async () => {
    const { store, storage } = setup({ branches: [branch('br1', 'Main'), branch('br2', 'North')] });
    await store.load();

    store.setActiveBranch('br2');
    expect(store.getState().activeBranchId).toBe('br2');
    expect(storage.data.get('active-branch:b1')).toBe('br2');

    store.setActiveBranch('someone-elses-branch');
    expect(store.getState().activeBranchId).toBe('br2');
  });

  it('keeps the current branch when branches are refreshed (e.g. after adding one)', async () => {
    const { store, api } = setup({ branches: [branch('br-main', 'Main')] });
    await store.load();
    expect(store.getState().activeBranchId).toBe('br-main');

    // A new branch that sorts BEFORE the current one must not take over.
    api.listBranches.mockResolvedValue([branch('br-a', 'Aardvark'), branch('br-main', 'Main')]);
    await store.refreshBranches();
    expect(store.getState().activeBranchId).toBe('br-main');

    // If the active branch disappears, fall back sensibly.
    api.listBranches.mockResolvedValue([branch('br-a', 'Aardvark')]);
    await store.refreshBranches();
    expect(store.getState().activeBranchId).toBe('br-a');
  });

  it('answers can() from the ACTIVE membership’s permissions only', async () => {
    const { store } = setup({
      memberships: [
        membership('b1', 'Alpha', ['business.view', 'employees.manage']),
        membership('b2', 'Bravo', ['business.view'], 'cashier'),
      ],
    });
    await store.load();
    expect(store.can('employees.manage')).toBe(true);
    expect(store.can('audit.view')).toBe(false);

    await store.setActiveBusiness('b2');
    expect(store.can('employees.manage')).toBe(false);
  });

  it('reports an error state when the server call fails, and can retry', async () => {
    const { store, api } = setup();
    api.getMe.mockRejectedValueOnce(new Error('Server down'));
    await store.load();
    expect(store.getState()).toMatchObject({ status: 'error', error: 'Server down' });

    await store.ensureLoaded();
    expect(store.getState().status).toBe('ready');
  });

  it('survives a branches failure (secondary data)', async () => {
    const { store, api } = setup();
    api.listBranches.mockRejectedValue(new Error('branches down'));
    await store.load();
    expect(store.getState().status).toBe('ready');
    expect(store.getState().branches).toEqual([]);
  });

  it('shares one request between concurrent loads and loads once via ensureLoaded', async () => {
    const { store, api } = setup();
    await Promise.all([store.load(), store.load(), store.ensureLoaded()]);
    expect(api.getMe).toHaveBeenCalledOnce();
    await store.ensureLoaded();
    expect(api.getMe).toHaveBeenCalledOnce();
  });

  it('forgets everything on clear() and ignores a response that arrives afterwards', async () => {
    let release = () => {};
    const { store, api } = setup();
    api.getMe.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              user: { id: 'u1', email: null, fullName: 'Old user' },
              memberships: [membership('b1', 'Alpha')],
            });
        }),
    );

    const pending = store.load();
    store.clear(); // e.g. the user signed out while the request was in flight
    release();
    await pending;

    expect(store.getState().status).toBe('idle');
    expect(store.getState().profile).toBeNull();
    expect(store.getState().memberships).toEqual([]);
  });

  it('notifies subscribers', async () => {
    const { store } = setup();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    await store.load();
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    unsubscribe();
    store.clear();
    expect(listener).not.toHaveBeenCalled();
  });
});
