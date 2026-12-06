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
  /** @type {Map<string, any>} */
  const queue = new Map();
  let seq = 0;
  return {
    queue,
    deviceId: async () => 'dev_testdevice1234',
    nextLocalSeq: async () => ++seq,
    queueAdd: async (r) => void queue.set(r.localId, { ...r }),
    queueGet: async (id) => (queue.has(id) ? { ...queue.get(id) } : null),
    queueUpdate: async (id, patch) => void queue.set(id, { ...queue.get(id), ...patch }),
    queueList: async () =>
      [...queue.values()].map((r) => ({ ...r })).sort((a, b) => a.createdAt - b.createdAt),
    queueRemove: async (id) => void queue.delete(id),
    clearCatalogue: vi.fn(async () => {
      info = null;
    }),
    list: async () => [],
    categories: async () => [],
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
    sendSale: vi.fn(async (record) => ({
      saleId: `sale-${record.localRef}`,
      invoiceNumber: 'INV-000001',
      totalCents: 10000,
      status: 'synced',
      conflicts: [],
    })),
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
    tickMs: 3_600_000,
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
  const aSale = {
    items: [
      {
        variantId: 'v1',
        name: 'Tea',
        sku: 'TEA',
        unit: 'each',
        unitPriceCents: 5000,
        rateBps: 1500,
        quantity: 2,
      },
    ],
    tenderedCents: 10000,
    branch: { id: 'br', name: 'Main' },
  };

  it('keeps an offline cash sale on the device and sends it when online', async () => {
    const t = setup({ takenAgoMs: HOUR });
    t.service.start();
    await settle();
    await settle();
    expect(t.service.getState().canSellOffline).toBe(true);
    const record = await t.service.sellOffline(aSale);
    expect(record).toMatchObject({
      status: 'LOCAL_PENDING',
      localRef: expect.stringMatching(/^OFF-/),
    });
    await settle();
    await settle();
    expect(t.api.sendSale).toHaveBeenCalledOnce();
    expect(t.service.getState().queue).toMatchObject({ unsynced: 0, synced: 1 });
  });

  it('keeps the sale, and does not send it, while the device is offline', async () => {
    const t = setup({ takenAgoMs: HOUR, online: false });
    t.service.start();
    await settle();
    await settle();
    await t.service.sellOffline(aSale);
    await settle();
    expect(t.api.sendSale).not.toHaveBeenCalled();
    expect(t.service.getState().queue).toMatchObject({ unsynced: 1, waiting: 1 });
  });

  it('will not sell from a catalogue that is too old, or when offline selling is off', async () => {
    const old = setup({ takenAgoMs: 8 * 24 * HOUR, online: false });
    old.service.start();
    await settle();
    await settle();
    expect(old.service.getState().canSellOffline).toBe(false);
    await expect(old.service.sellOffline(aSale)).rejects.toThrow(/not available/);

    const off = setup({ enabled: false });
    off.service.start();
    await settle();
    await settle();
    await expect(off.service.sellOffline(aSale)).rejects.toThrow(/not available/);
  });

  it('keeps unsent sales when the person signs out, so nothing is lost', async () => {
    const t = setup({ takenAgoMs: HOUR, online: false });
    t.service.start();
    await settle();
    await settle();
    await t.service.sellOffline(aSale);
    t.signOut();
    await settle();
    expect(t.store.destroy).not.toHaveBeenCalled();
    expect(t.store.close).toHaveBeenCalled();
    expect(t.store.queue.size).toBe(1);
  });

  it('keeps unsent sales when offline selling is switched off, and still sends them', async () => {
    const t = setup({ takenAgoMs: HOUR, online: false });
    t.service.start();
    await settle();
    await settle();
    await t.service.sellOffline(aSale);
    t.api.getSettings.mockResolvedValue({ enabled: false, maxAgeDays: 7 });
    await t.service.reloadSettings();
    await settle();
    expect(t.store.destroy).not.toHaveBeenCalled();
    expect(t.store.clearCatalogue).toHaveBeenCalled();
    expect(t.service.getState().info).toBeNull();
    expect(t.store.queue.size).toBe(1);
  });

  it('puts a sale caught mid-send back to waiting on the next start', async () => {
    const t = setup({ takenAgoMs: HOUR, online: false });
    t.store.queue.set('stuck', {
      localId: 'stuck',
      localRef: 'OFF-TEST-0001',
      status: 'SYNCING',
      createdAt: 1,
    });
    t.service.start();
    await settle();
    await settle();
    expect(t.store.queue.get('stuck').status).toBe('LOCAL_PENDING');
  });

  it('counts the sales by state', async () => {
    const t = setup({ takenAgoMs: HOUR, online: false });
    t.store.queue.set('a', { localId: 'a', status: 'REQUIRES_REVIEW', createdAt: 1 });
    t.store.queue.set('b', { localId: 'b', status: 'SYNC_FAILED', createdAt: 2 });
    t.store.queue.set('c', { localId: 'c', status: 'SYNCED', createdAt: 3 });
    t.service.start();
    await settle();
    await settle();
    expect(t.service.getState().queue).toEqual({
      unsynced: 2,
      waiting: 0,
      failed: 1,
      review: 1,
      syncing: 0,
      synced: 1,
    });
  });
});
