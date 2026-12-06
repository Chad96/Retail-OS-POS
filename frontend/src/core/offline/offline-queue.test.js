import { describe, expect, it, vi } from 'vitest';
import { backoffMs, classifyError, createOfflineQueue, QUEUE_STATES } from './offline-queue.js';

/** A queue store that keeps records in memory, like the real one does on disk. */
function memoryStore() {
  /** @type {Map<string, any>} */
  const rows = new Map();
  return {
    rows,
    queueAdd: async (r) => void rows.set(r.localId, { ...r }),
    queueGet: async (id) => (rows.has(id) ? { ...rows.get(id) } : null),
    queueUpdate: async (id, patch) => void rows.set(id, { ...rows.get(id), ...patch }),
    queueList: async () =>
      [...rows.values()].map((r) => ({ ...r })).sort((a, b) => a.createdAt - b.createdAt),
    queueRemove: async (id) => void rows.delete(id),
  };
}

const draft = (n, extra = {}) => ({
  localId: `local-${n}`,
  localRef: `OFF-TEST-000${n}`,
  idempotencyKey: `off_key_${n}`,
  businessId: 'biz',
  branchId: 'branch',
  snapshotId: 'snap',
  deviceId: 'dev_test',
  soldAt: '2026-12-10T10:00:00.000Z',
  createdAt: 1000 + n,
  items: [{ variantId: 'v1', quantity: 1 }],
  cashTenderedCents: 5000,
  preview: {},
  ...extra,
});

const ok = (n) => ({
  saleId: `sale-${n}`,
  invoiceNumber: `INV-00000${n}`,
  totalCents: 5000,
  status: 'synced',
  conflicts: [],
});
const httpError = (status, message = 'nope') => Object.assign(new Error(message), { status });

describe('backoff', () => {
  it('waits longer each time, up to 15 minutes', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(backoffMs)).toEqual([
      5000, 15000, 60000, 300000, 900000, 900000, 900000,
    ]);
  });
});

describe('classifying a failed send', () => {
  it('retries when there is no connection or the server is struggling', () => {
    expect(classifyError(new TypeError('Failed to fetch'))).toBe('retry');
    expect(classifyError(httpError(0))).toBe('retry');
    expect(classifyError(httpError(500))).toBe('retry');
    expect(classifyError(httpError(503))).toBe('retry');
    expect(classifyError(httpError(429))).toBe('retry');
    expect(classifyError(httpError(408))).toBe('retry');
  });

  it('stops for sign-in, and sends a refusal to a person', () => {
    expect(classifyError(httpError(401))).toBe('auth');
    for (const status of [400, 403, 404, 409, 422]) {
      expect(classifyError(httpError(status))).toBe('review');
    }
  });
});

describe('the offline queue', () => {
  it('keeps a new sale waiting, and sends it oldest first', async () => {
    const store = memoryStore();
    const order = [];
    const queue = createOfflineQueue({
      store,
      send: async (r) => {
        order.push(r.localRef);
        return ok(order.length);
      },
    });
    await queue.enqueue(draft(2));
    await queue.enqueue(draft(1));
    expect((await queue.list()).every((r) => r.status === QUEUE_STATES.PENDING)).toBe(true);
    expect(await queue.unsyncedCount()).toBe(2);

    const result = await queue.sync();
    expect(result).toEqual({ sent: 2, stopped: null });
    expect(order).toEqual(['OFF-TEST-0001', 'OFF-TEST-0002']);
    expect(await queue.unsyncedCount()).toBe(0);
    const [first] = await queue.list();
    expect(first.status).toBe(QUEUE_STATES.SYNCED);
    expect(first.result).toMatchObject({ saleId: 'sale-1', invoiceNumber: 'INV-000001' });
  });

  it('sends the same idempotency key every time, so a retry cannot double-charge', async () => {
    const store = memoryStore();
    const keys = [];
    let calls = 0;
    const queue = createOfflineQueue({
      store,
      now: () => 0,
      send: async (r) => {
        keys.push(r.idempotencyKey);
        if (++calls === 1) throw httpError(503);
        return ok(1);
      },
    });
    await queue.enqueue(draft(1));
    await queue.sync();
    await queue.sync({ force: true });
    expect(keys).toEqual(['off_key_1', 'off_key_1']);
  });

  it('keeps a sale with a temporary problem and retries after the backoff', async () => {
    const store = memoryStore();
    let clock = 10_000;
    const send = vi.fn().mockRejectedValueOnce(httpError(503, 'busy')).mockResolvedValueOnce(ok(1));
    const queue = createOfflineQueue({ store, send, now: () => clock });
    await queue.enqueue(draft(1));

    await queue.sync();
    let [record] = await queue.list();
    expect(record).toMatchObject({
      status: QUEUE_STATES.FAILED,
      attempts: 1,
      lastError: 'busy',
      nextAttemptAt: 15_000,
    });

    clock = 12_000; // too soon
    await queue.sync();
    expect(send).toHaveBeenCalledTimes(1);

    clock = 15_000;
    await queue.sync();
    [record] = await queue.list();
    expect(record.status).toBe(QUEUE_STATES.SYNCED);
  });

  it('"Sync now" does not wait for the backoff', async () => {
    const store = memoryStore();
    const send = vi.fn().mockRejectedValueOnce(httpError(500)).mockResolvedValueOnce(ok(1));
    const queue = createOfflineQueue({ store, send, now: () => 0 });
    await queue.enqueue(draft(1));
    await queue.sync();
    await queue.sync({ force: true });
    expect((await queue.list())[0].status).toBe(QUEUE_STATES.SYNCED);
  });

  it('keeps a refused sale for a person, with the reason, and never drops it', async () => {
    const store = memoryStore();
    const queue = createOfflineQueue({
      store,
      send: async () => {
        throw httpError(409, 'Open your register before selling');
      },
    });
    await queue.enqueue(draft(1));
    await queue.sync();
    const [record] = await queue.list();
    expect(record).toMatchObject({
      status: QUEUE_STATES.REVIEW,
      lastError: 'Open your register before selling',
    });
    expect(await queue.unsyncedCount()).toBe(1);
    // A refused sale is not hammered: it waits for a person.
    const send = vi.fn(async () => ok(1));
    const again = createOfflineQueue({ store, send });
    await again.sync();
    expect(send).not.toHaveBeenCalled();
  });

  it('lets a person try a refused sale again', async () => {
    const store = memoryStore();
    let allowed = false;
    const queue = createOfflineQueue({
      store,
      send: async () => {
        if (!allowed) throw httpError(409, 'Open your register before selling');
        return ok(1);
      },
    });
    await queue.enqueue(draft(1));
    await queue.sync();
    allowed = true;
    await queue.retry('local-1');
    expect((await queue.list())[0]).toMatchObject({ status: QUEUE_STATES.PENDING, attempts: 0 });
    await queue.sync();
    expect((await queue.list())[0].status).toBe(QUEUE_STATES.SYNCED);
  });

  it('stops quietly when sign-in has lapsed, and leaves every sale waiting', async () => {
    const store = memoryStore();
    const send = vi.fn(async () => {
      throw httpError(401);
    });
    const queue = createOfflineQueue({ store, send });
    await queue.enqueue(draft(1));
    await queue.enqueue(draft(2));
    const result = await queue.sync();
    expect(result.stopped).toBe('auth');
    expect(send).toHaveBeenCalledTimes(1);
    expect((await queue.list()).map((r) => r.status)).toEqual([
      QUEUE_STATES.PENDING,
      QUEUE_STATES.PENDING,
    ]);
  });

  it('stops after the first no-connection failure rather than failing every sale', async () => {
    const store = memoryStore();
    const send = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const queue = createOfflineQueue({ store, send, now: () => 0 });
    await queue.enqueue(draft(1));
    await queue.enqueue(draft(2));
    await queue.sync();
    expect(send).toHaveBeenCalledTimes(1);
    const statuses = (await queue.list()).map((r) => r.status);
    expect(statuses).toEqual([QUEUE_STATES.FAILED, QUEUE_STATES.PENDING]);
  });

  it('recovers a sale caught mid-send by a refresh, and sends it again safely', async () => {
    const store = memoryStore();
    const queue = createOfflineQueue({ store, send: async () => ok(1) });
    await queue.enqueue(draft(1));
    await store.queueUpdate('local-1', { status: QUEUE_STATES.SYNCING });
    await queue.recoverInterrupted();
    expect((await queue.list())[0].status).toBe(QUEUE_STATES.PENDING);
    await queue.sync();
    expect((await queue.list())[0].status).toBe(QUEUE_STATES.SYNCED);
  });

  it('records what the server said, including a flag for review', async () => {
    const store = memoryStore();
    const queue = createOfflineQueue({
      store,
      send: async () => ({
        ...ok(1),
        status: 'needs_review',
        conflicts: [{ kind: 'price_changed', description: 'Tea' }],
      }),
    });
    await queue.enqueue(draft(1));
    await queue.sync();
    const [record] = await queue.list();
    expect(record.status).toBe(QUEUE_STATES.SYNCED);
    expect(record.result.status).toBe('needs_review');
    expect(record.result.conflicts).toHaveLength(1);
  });

  it('does not run two syncs at once', async () => {
    const store = memoryStore();
    let release = () => {};
    const send = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve(ok(1));
        }),
    );
    const queue = createOfflineQueue({ store, send });
    await queue.enqueue(draft(1));
    const first = queue.sync();
    await new Promise((r) => setTimeout(r, 0));
    const second = await queue.sync();
    expect(second.sent).toBe(0);
    release();
    await first;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('tidies away old confirmed sales, and never an unconfirmed one', async () => {
    const store = memoryStore();
    let clock = 0;
    const queue = createOfflineQueue({ store, send: async () => ok(1), now: () => clock });
    await queue.enqueue(draft(1));
    await queue.sync();
    await queue.enqueue(draft(2, { createdAt: 5000 }));
    await store.queueUpdate('local-2', { status: QUEUE_STATES.REVIEW });
    clock = 8 * 24 * 3_600_000;
    await queue.pruneSynced();
    const left = await queue.list();
    expect(left.map((r) => r.localId)).toEqual(['local-2']);
  });
});
