import { appEvents } from '../events/event-bus.js';
import { CONNECTIVITY_CHANGED } from '../events/connectivity.js';
import { freshnessOf, refreshCatalogue } from './catalogue-cache.js';
import { createOfflineQueue, QUEUE_STATES } from './offline-queue.js';
import { buildOfflineSale } from './offline-sale.js';

/**
 * @typedef {import('./catalogue-cache.js').SnapshotInfo} SnapshotInfo
 * @typedef {import('./catalogue-cache.js').Freshness} Freshness
 * @typedef {import('./offline-db.js').OfflineStore} OfflineStore
 * @typedef {import('./offline-queue.js').QueueRecord} QueueRecord
 *
 * @typedef {{
 *   unsynced: number, waiting: number, failed: number, review: number,
 *   syncing: number, synced: number,
 * }} QueueCounts
 *
 * @typedef {{
 *   supported: boolean,
 *   settings: { enabled: boolean, maxAgeDays: number } | null,
 *   info: SnapshotInfo | null,
 *   freshness: Freshness,
 *   canSellOffline: boolean,
 *   busy: boolean,
 *   syncing: boolean,
 *   error: string | null,
 *   persisted: boolean | null,
 *   usageBytes: number | null,
 *   queue: QueueCounts,
 * }} OfflineState
 */

/** Do not hammer the server: at most one automatic catalogue attempt a minute. */
const MIN_AUTO_INTERVAL_MS = 60_000;
/** While anything waits to be sent, look again this often (the queue applies its own backoff). */
const SYNC_TICK_MS = 30_000;

const EMPTY_QUEUE = /** @type {QueueCounts} */ ({
  unsynced: 0,
  waiting: 0,
  failed: 0,
  review: 0,
  syncing: 0,
  synced: 0,
});

/** @param {QueueRecord[]} records @returns {QueueCounts} */
export function countQueue(records) {
  const count = (/** @type {string} */ status) => records.filter((r) => r.status === status).length;
  const synced = count(QUEUE_STATES.SYNCED);
  return {
    unsynced: records.length - synced,
    waiting: count(QUEUE_STATES.PENDING),
    failed: count(QUEUE_STATES.FAILED),
    review: count(QUEUE_STATES.REVIEW),
    syncing: count(QUEUE_STATES.SYNCING),
    synced,
  };
}

/**
 * Keeps this device's offline data in step with the business: whether offline selling is on,
 * the downloaded catalogue and how fresh it is, and the queue of sales made while offline.
 *
 * Privacy and safety rules:
 * - data is stored per business and user;
 * - the catalogue is removed when offline selling is switched off, and everything is removed
 *   when the person signs out, EXCEPT while sales that the server has not yet confirmed are
 *   still on the device: those are the only copy, so they are kept (and sent when the same
 *   person signs in again). The sign-out button itself asks the person to sync first.
 *
 * @param {{
 *   auth: import('../auth/auth-store.js').AuthStore,
 *   workspace: import('../auth/workspace-store.js').WorkspaceStore,
 *   api: {
 *     getSettings: () => Promise<{ enabled: boolean, maxAgeDays: number }>,
 *     getSnapshot: () => Promise<unknown>,
 *     sendSale: (record: QueueRecord) => Promise<any>,
 *   },
 *   openStore: (scope: { businessId: string, userId: string }) => OfflineStore,
 *   businessName?: () => string,
 *   supported?: boolean,
 *   now?: () => number,
 *   isOnline?: () => boolean,
 *   tickMs?: number,
 * }} deps
 */
export function createOfflineService(deps) {
  const now = deps.now ?? (() => Date.now());
  const isOnline = deps.isOnline ?? (() => navigator.onLine);

  /** @type {OfflineState} */
  let state = {
    supported: deps.supported ?? true,
    settings: null,
    info: null,
    freshness: 'none',
    canSellOffline: false,
    busy: false,
    syncing: false,
    error: null,
    persisted: null,
    usageBytes: null,
    queue: { ...EMPTY_QUEUE },
  };
  /** @type {Set<(state: OfflineState) => void>} */
  const listeners = new Set();
  /** @type {{ businessId: string, userId: string } | null} */
  let scope = null;
  /** @type {OfflineStore | null} */
  let store = null;
  /** @type {ReturnType<typeof createOfflineQueue> | null} */
  let queue = null;
  let lastAutoAt = 0;
  // Bumped whenever the scope changes so a slow response for an old scope is ignored.
  let generation = 0;
  let started = false;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let ticker;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let retryTimer;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  /** @param {Partial<OfflineState>} patch */
  const setState = (patch) => {
    state = { ...state, ...patch };
    state.freshness = state.settings?.enabled
      ? freshnessOf(state.info, state.settings.maxAgeDays, now())
      : 'none';
    state.canSellOffline = Boolean(
      state.supported && state.settings?.enabled && state.info && state.freshness !== 'expired',
    );
    listeners.forEach((listener) => listener(state));
  };

  async function refreshQueueState() {
    if (!store) {
      setState({ queue: { ...EMPTY_QUEUE } });
      return;
    }
    try {
      setState({ queue: countQueue(await store.queueList()) });
    } catch {
      /* the counts are informational */
    }
  }

  /** Opens the store and its queue for the current person, once. */
  function ensureStore() {
    if (!scope) return null;
    if (!store) {
      store = deps.openStore(scope);
      queue = createOfflineQueue({
        store,
        send: (record) => deps.api.sendSale(record),
        now,
        onChange: () => void refreshQueueState(),
      });
    }
    return store;
  }

  function closeStore() {
    store?.close();
    store = null;
    queue = null;
  }

  async function readStorageFacts() {
    if (typeof navigator === 'undefined' || !navigator.storage) return;
    try {
      const [persisted, estimate] = await Promise.all([
        navigator.storage.persisted?.() ?? Promise.resolve(null),
        navigator.storage.estimate?.() ?? Promise.resolve(null),
      ]);
      setState({ persisted, usageBytes: estimate?.usage ?? null });
    } catch {
      /* storage facts are informational only */
    }
  }

  /** @param {OfflineStore} target */
  async function unsyncedIn(target) {
    try {
      return countQueue(await target.queueList()).unsynced;
    } catch {
      // If we cannot tell, assume there is something to protect.
      return 1;
    }
  }

  /** Sign-out or a different person: delete everything, unless unsent sales are on the device. */
  async function dropLocalData() {
    const old = store;
    store = null;
    queue = null;
    if (old) {
      try {
        if ((await unsyncedIn(old)) > 0) old.close();
        else await old.destroy();
      } catch {
        /* nothing more can be done */
      }
    }
    setState({ info: null, settings: null, error: null, queue: { ...EMPTY_QUEUE } });
  }

  /** @param {number} gen */
  async function loadForScope(gen) {
    if (!state.supported || !scope) return;
    try {
      const settings = await deps.api.getSettings();
      if (gen !== generation) return;
      const current = ensureStore();
      if (!current || !queue) return;
      await queue.recoverInterrupted();
      if (!settings.enabled) {
        // Offline selling is off. Keep nothing on the device, unless sales not yet sent
        // are still here: then only the catalogue goes, and those sales still get sent.
        if ((await unsyncedIn(current)) === 0) {
          const unused = current;
          closeStore();
          await unused.destroy();
        } else {
          await current.clearCatalogue();
        }
        if (gen !== generation) return;
        setState({ settings, info: null, error: null });
        await refreshQueueState();
        void maybeSync();
        return;
      }
      const info = await current.getSnapshotInfo();
      if (gen !== generation) return;
      setState({ settings, info, error: null });
      await refreshQueueState();
      void readStorageFacts();
      void maybeRefresh();
      void maybeSync();
    } catch {
      // Offline or the server is down: keep what is on the device and what we knew.
      if (gen !== generation) return;
      try {
        const current = ensureStore();
        const info = (await current?.getSnapshotInfo()) ?? null;
        await queue?.recoverInterrupted();
        if (gen === generation) {
          setState({ info });
          await refreshQueueState();
        }
      } catch {
        /* ignore */
      }
    }
  }

  /** Refreshes quietly when due, the till is online, and the person is allowed to sell. */
  async function maybeRefresh() {
    if (!state.settings?.enabled || state.busy || !isOnline()) return;
    if (!deps.workspace.can('sales.create')) return;
    if (state.freshness === 'fresh') return;
    if (now() - lastAutoAt < MIN_AUTO_INTERVAL_MS) return;
    lastAutoAt = now();
    await refresh();
  }

  /** Sends waiting sales when the device is online. @param {{ force?: boolean }} [options] */
  async function maybeSync(options = {}) {
    if (!queue || !isOnline() || state.syncing) return;
    if (state.queue.unsynced === 0 && !options.force) return;
    setState({ syncing: true });
    const gen = generation;
    try {
      await queue.sync(options);
      await queue.pruneSynced();
    } finally {
      if (gen === generation) setState({ syncing: false });
      await refreshQueueState();
      if (gen === generation) await scheduleRetry();
    }
  }

  /** After a failed send, look again when its backoff is up (not only on the next tick). */
  async function scheduleRetry() {
    clearTimeout(retryTimer);
    if (!queue) return;
    const failed = (await queue.list()).filter((r) => r.status === QUEUE_STATES.FAILED);
    if (failed.length === 0) return;
    const soonest = Math.min(...failed.map((r) => r.nextAttemptAt));
    retryTimer = setTimeout(() => void maybeSync(), Math.max(1000, soonest - now()));
  }

  /** Downloads the catalogue now. Resolves to true on success. */
  async function refresh() {
    if (!store || !scope || !state.settings?.enabled) return false;
    const gen = generation;
    const current = scope;
    setState({ busy: true, error: null });
    try {
      const info = await refreshCatalogue({
        fetchSnapshot: () => deps.api.getSnapshot(),
        store,
        businessId: current.businessId,
      });
      if (gen !== generation) return false;
      setState({ info, busy: false });
      void readStorageFacts();
      return true;
    } catch (error) {
      if (gen === generation) {
        setState({
          busy: false,
          error: error instanceof Error ? error.message : 'The catalogue could not be downloaded.',
        });
      }
      return false;
    }
  }

  /** Re-reads the setting after it has been changed. */
  async function reloadSettings() {
    generation += 1;
    await loadForScope(generation);
  }

  /** @param {import('../auth/auth-store.js').AuthState} auth */
  function onScopeMaybeChanged(auth) {
    const userId = auth.user?.id ?? null;
    const businessId = deps.workspace.getState().activeBusinessId;
    const next = userId && businessId ? { businessId, userId } : null;
    const same = next?.userId === scope?.userId && next?.businessId === scope?.businessId;
    if (same) return;

    const hadUser = scope?.userId ?? null;
    generation += 1;
    const gen = generation;
    const signedOut = hadUser !== null && userId === null;
    const switchedUser = hadUser !== null && userId !== null && userId !== hadUser;
    scope = next;
    if (signedOut || switchedUser) {
      // Shared devices: a signed-out person's data does not stay behind (unsent sales excepted).
      void dropLocalData().then(() => {
        if (scope && gen === generation) void loadForScope(gen);
      });
      return;
    }
    closeStore();
    setState({ info: null, settings: null, error: null, queue: { ...EMPTY_QUEUE } });
    if (scope) void loadForScope(gen);
  }

  return {
    getState: () => state,

    /** @param {(state: OfflineState) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    start() {
      if (started) return;
      started = true;
      const check = () => onScopeMaybeChanged(deps.auth.getState());
      unsubscribers.push(deps.auth.subscribe(check), deps.workspace.subscribe(check));
      unsubscribers.push(
        appEvents.on(CONNECTIVITY_CHANGED, (/** @type {boolean} */ online) => {
          if (online) {
            void maybeRefresh();
            void maybeSync();
          }
        }),
      );
      ticker = setInterval(() => void maybeSync(), deps.tickMs ?? SYNC_TICK_MS);
      check();
    },

    stop() {
      unsubscribers.splice(0).forEach((off) => off());
      clearInterval(ticker);
      clearTimeout(retryTimer);
      started = false;
    },

    refresh,
    reloadSettings,

    /** Sends waiting sales now, ignoring the retry wait. */
    syncNow: () => maybeSync({ force: true }),

    /**
     * Keeps a cash sale made while offline. Resolves once it is safely stored on the device.
     *
     * @param {{
     *   items: Parameters<typeof buildOfflineSale>[0]['items'],
     *   tenderedCents: number,
     *   branch: { id: string, name: string },
     * }} sale
     * @returns {Promise<QueueRecord>}
     */
    async sellOffline(sale) {
      if (!store || !queue || !scope || !state.info || !state.canSellOffline) {
        throw new Error('Offline selling is not available on this device right now.');
      }
      const record = buildOfflineSale({
        items: sale.items,
        tenderedCents: sale.tenderedCents,
        snapshotId: state.info.snapshotId,
        businessId: scope.businessId,
        businessName: deps.businessName?.() ?? '',
        branch: sale.branch,
        deviceId: await store.deviceId(),
        localSeq: await store.nextLocalSeq(),
        now: now(),
      });
      const stored = await queue.enqueue(record);
      void maybeSync();
      return stored;
    },

    /** Every offline sale on this device, oldest first. */
    listQueue: () => queue?.list() ?? Promise.resolve([]),

    /** Another attempt at a sale that failed or was refused. @param {string} localId */
    async retrySale(localId) {
      await queue?.retry(localId);
      await maybeSync({ force: true });
    },

    /** Removes the downloaded catalogue from this device. Unsent sales are never touched. */
    async clearLocalData() {
      await store?.clearCatalogue();
      setState({ info: null });
    },

    /** Asks the browser not to evict this site's data under storage pressure. */
    async requestPersistence() {
      try {
        await navigator.storage?.persist?.();
      } catch {
        /* the browser decides; we only report what it says */
      }
      await readStorageFacts();
    },

    /** Lookups for the offline till. */
    findByCode: (/** @type {string} */ code) => store?.findByCode(code) ?? Promise.resolve(null),
    search: (/** @type {string} */ text, limit) =>
      store?.search(text, limit) ?? Promise.resolve([]),
    list: (/** @type {number | undefined} */ limit, /** @type {string | undefined} */ category) =>
      store?.list(limit, category) ?? Promise.resolve([]),
    categories: () => store?.categories() ?? Promise.resolve([]),
  };
}

/** @typedef {ReturnType<typeof createOfflineService>} OfflineService */
