import { appEvents } from '../events/event-bus.js';
import { CONNECTIVITY_CHANGED } from '../events/connectivity.js';
import { freshnessOf, refreshCatalogue } from './catalogue-cache.js';

/**
 * @typedef {import('./catalogue-cache.js').SnapshotInfo} SnapshotInfo
 * @typedef {import('./catalogue-cache.js').Freshness} Freshness
 * @typedef {import('./offline-db.js').OfflineStore} OfflineStore
 *
 * @typedef {{
 *   supported: boolean,
 *   settings: { enabled: boolean, maxAgeDays: number } | null,
 *   info: SnapshotInfo | null,
 *   freshness: Freshness,
 *   busy: boolean,
 *   error: string | null,
 *   persisted: boolean | null,
 *   usageBytes: number | null,
 * }} OfflineState
 */

/** Do not hammer the server: at most one automatic attempt a minute. */
const MIN_AUTO_INTERVAL_MS = 60_000;

/**
 * Keeps this device's offline data in step with the business: whether offline selling is on,
 * the downloaded catalogue and how fresh it is. Phase 9a covers the catalogue; the queue of
 * offline sales is added in 9b.
 *
 * Privacy rules: data is stored per business and user; it is removed when offline selling is
 * switched off for the business and when the person signs out.
 *
 * @param {{
 *   auth: import('../auth/auth-store.js').AuthStore,
 *   workspace: import('../auth/workspace-store.js').WorkspaceStore,
 *   api: {
 *     getSettings: () => Promise<{ enabled: boolean, maxAgeDays: number }>,
 *     getSnapshot: () => Promise<unknown>,
 *   },
 *   openStore: (scope: { businessId: string, userId: string }) => OfflineStore,
 *   supported?: boolean,
 *   now?: () => number,
 *   isOnline?: () => boolean,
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
    busy: false,
    error: null,
    persisted: null,
    usageBytes: null,
  };
  /** @type {Set<(state: OfflineState) => void>} */
  const listeners = new Set();
  /** @type {{ businessId: string, userId: string } | null} */
  let scope = null;
  /** @type {OfflineStore | null} */
  let store = null;
  let lastAutoAt = 0;
  // Bumped whenever the scope changes so a slow response for an old scope is ignored.
  let generation = 0;
  let started = false;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  /** @param {Partial<OfflineState>} patch */
  const setState = (patch) => {
    state = { ...state, ...patch };
    state.freshness = state.settings?.enabled
      ? freshnessOf(state.info, state.settings.maxAgeDays, now())
      : 'none';
    listeners.forEach((listener) => listener(state));
  };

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

  async function dropLocalData() {
    const old = store;
    store = null;
    if (old) {
      try {
        await old.destroy();
      } catch {
        /* nothing more can be done; the data is also cleared on next sign-in */
      }
    }
    setState({ info: null, settings: null, error: null });
  }

  /** @param {number} gen */
  async function loadForScope(gen) {
    if (!state.supported || !scope) return;
    try {
      const settings = await deps.api.getSettings();
      if (gen !== generation) return;
      if (!store) store = deps.openStore(scope);
      if (!settings.enabled) {
        // Offline selling is off: keep nothing on the device, not even an empty database.
        const unused = store;
        store = null;
        await unused.destroy();
        if (gen !== generation) return;
        setState({ settings, info: null, error: null });
        return;
      }
      const info = await store.getSnapshotInfo();
      if (gen !== generation) return;
      setState({ settings, info, error: null });
      void readStorageFacts();
      void maybeRefresh();
    } catch {
      // Offline or the server is down: keep what is on the device and what we knew.
      if (gen !== generation) return;
      try {
        if (!store && scope) store = deps.openStore(scope);
        const info = (await store?.getSnapshotInfo()) ?? null;
        if (gen === generation) setState({ info });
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
      // Shared devices: a signed-out person's data does not stay behind.
      void dropLocalData().then(() => {
        if (scope && gen === generation) void loadForScope(gen);
      });
      return;
    }
    store?.close();
    store = null;
    setState({ info: null, settings: null, error: null });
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
          if (online) void maybeRefresh();
        }),
      );
      check();
    },

    stop() {
      unsubscribers.splice(0).forEach((off) => off());
      started = false;
    },

    refresh,
    reloadSettings,

    /** Removes the offline data from this device. */
    async clearLocalData() {
      await store?.clear();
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

    /** Lookup for the offline till (9b). */
    findByCode: (/** @type {string} */ code) => store?.findByCode(code) ?? Promise.resolve(null),
    search: (/** @type {string} */ text, limit) =>
      store?.search(text, limit) ?? Promise.resolve([]),
  };
}

/** @typedef {ReturnType<typeof createOfflineService>} OfflineService */
