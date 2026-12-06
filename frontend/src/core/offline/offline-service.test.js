import { describe, expect, it, vi } from 'vitest';
import { appEvents } from '../events/event-bus.js';
import { CONNECTIVITY_CHANGED } from '../events/connectivity.js';
import { createOfflineService } from './offline-service.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const HOUR = 3_600_000;

/** A store that remembers things in memory, like the real one does on disk. */
function fakeStore() {
  /** @type {any} */
  let info = null;
  return {
    saveSnapshot: vi.fn(async (snapshot) => {
      info = { ...snapshot, items: undefined };
      return info;
    }),
    getSnapshotInfo: vi.fn(async () => info),
    findByCode: vi.fn(async () => null),
    search: vi.fn(async () => []),
    clear: vi.fn(async () => {
      info = null;
    }),
    close: vi.fn(),
    destroy: vi.fn(async () => {
      info = null;
    }),
    _set: (value) => {
      info = value;
    },
  };
}

function setup({ enabled = true, online = true, canSell = true, takenAgoMs = null } = {}) {
  let authState = { status: 'signed-in', user: { id: 'u1' } };
  let workspaceState = { activeBusinessId: 'biz-1' };
  const authListeners = new Set();
  const workspaceListeners = new Set();
  const store = fakeStore();
  if (takenAgoMs !== null) {
    store._set({ snapshotId: 'old', takenAt: new Date(NOW - takenAgoMs).toISOString() });
  }
  const api = {
    getSettings: vi.fn(async () => ({ enabled, maxAgeDays: 7 })),
    getSnapshot: vi.fn(async () => ({
      snapshotId: 'new',
      takenAt: new Date(NOW).toISOString(),
      contentHash: 'h',
      businessId: 'biz-1',
      timezone: 'Africa/Johannesburg',
      rateAsOf: '2026-12-10',
      maxAgeDays: 7,
      itemCount: 0,
      items: [],
    })),
  };
  let clock = NOW;
  const service = createOfflineService({
    auth: {
      getState: () => authState,
      subscribe: (l) => (authListeners.add(l), () => authListeners.delete(l)),
    },
    workspace: {
      getState: () => workspaceState,
      subscribe: (l) => (workspaceListeners.add(l), () => workspaceListeners.delete(l)),
      can: () => canSell,
    },
    api,
    openStore: () => store,
    now: () => clock,
    isOnline: () => online,
  });
  return {
    service,
    store,
    api,
    advance: (ms) => (clock += ms),
    signOut: () => {
      authState = { status: 'signed-out', user: null };
      authListeners.forEach((l) => l(authState));
    },
    signInAs: (id) => {
      authState = { status: 'signed-in', user: { id } };
      authListeners.forEach((l) => l(authState));
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the offline service', () => {
  it('downloads the catalogue once on start when offline selling is on and nothing is stored', async () => {
    const t = setup();
    t.service.start();
    await settle();
    await settle();
    expect(t.api.getSnapshot).toHaveBeenCalledOnce();
    expect(t.service.getState().freshness).toBe('fresh');
    expect(t.service.getState().info.snapshotId).toBe('new');
  });

  it('leaves a fresh catalogue alone', async () => {
    const t = setup({ takenAgoMs: HOUR });
    t.service.start();
    await settle();
    await settle();
    expect(t.api.getSnapshot).not.toHaveBeenCalled();
    expect(t.service.getState().freshness).toBe('fresh');
  });

  it('refreshes a stale catalogue, and reports an expired one until it does', async () => {
    const t = setup({ takenAgoMs: 8 * 24 * HOUR });
    let release = () => {};
    const original = t.api.getSnapshot.getMockImplementation();
    t.api.getSnapshot.mockImplementationOnce(async () => {
      await new Promise((resolve) => (release = resolve));
      return original();
    });
    t.service.start();
    await settle();
    await settle();
    // While the download is under way the old catalogue is too old to sell from.
    expect(t.service.getState().busy).toBe(true);
    expect(t.service.getState().freshness).toBe('expired');
    release();
    await settle();
    await settle();
    expect(t.api.getSnapshot).toHaveBeenCalledOnce();
    expect(t.service.getState().freshness).toBe('fresh');
  });

  it('keeps nothing on the device while offline selling is off', async () => {
    const t = setup({ enabled: false, takenAgoMs: HOUR });
    t.service.start();
    await settle();
    await settle();
    expect(t.store.destroy).toHaveBeenCalled();
    expect(t.api.getSnapshot).not.toHaveBeenCalled();
    expect(t.service.getState().info).toBeNull();
    expect(t.service.getState().freshness).toBe('none');
  });

  it('does not download while the device is offline, but keeps what it has', async () => {
    const t = setup({ online: false, takenAgoMs: 13 * HOUR });
    t.service.start();
    await settle();
    await settle();
    expect(t.api.getSnapshot).not.toHaveBeenCalled();
    expect(t.service.getState().freshness).toBe('stale');
  });

  it('does not download for someone who may not sell', async () => {
    const t = setup({ canSell: false });
    t.service.start();
    await settle();
    await settle();
    expect(t.api.getSnapshot).not.toHaveBeenCalled();
  });

  it('refreshes when the connection comes back', async () => {
    const t = setup({ takenAgoMs: 13 * HOUR });
    let online = false;
    const svc = createOfflineService({
      auth: { getState: () => ({ user: { id: 'u1' } }), subscribe: () => () => {} },
      workspace: {
        getState: () => ({ activeBusinessId: 'biz-1' }),
        subscribe: () => () => {},
        can: () => true,
      },
      api: t.api,
      openStore: () => t.store,
      now: () => NOW,
      isOnline: () => online,
    });
    svc.start();
    await settle();
    await settle();
    expect(t.api.getSnapshot).not.toHaveBeenCalled();
    online = true;
    appEvents.emit(CONNECTIVITY_CHANGED, true);
    await settle();
    await settle();
    expect(t.api.getSnapshot).toHaveBeenCalledOnce();
    svc.stop();
  });

  it('reports a failed download without losing the old catalogue', async () => {
    const t = setup({ takenAgoMs: 13 * HOUR });
    t.api.getSnapshot.mockRejectedValueOnce(new Error('The server is busy'));
    t.service.start();
    await settle();
    await settle();
    const state = t.service.getState();
    expect(state.error).toBe('The server is busy');
    expect(state.info.snapshotId).toBe('old');
    expect(state.freshness).toBe('stale');
  });

  it('removes the person’s data from the device when they sign out', async () => {
    const t = setup({ takenAgoMs: HOUR });
    t.service.start();
    await settle();
    t.signOut();
    await settle();
    expect(t.store.destroy).toHaveBeenCalled();
    expect(t.service.getState().info).toBeNull();
  });

  it('removes the data when a different person signs in on the same device', async () => {
    const t = setup({ takenAgoMs: HOUR });
    t.service.start();
    await settle();
    t.signInAs('u2');
    await settle();
    expect(t.store.destroy).toHaveBeenCalled();
  });

  it('can clear the device on request', async () => {
    const t = setup({ takenAgoMs: HOUR });
    t.service.start();
    await settle();
    await t.service.clearLocalData();
    expect(t.service.getState().info).toBeNull();
  });
});
