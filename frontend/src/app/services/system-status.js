import { appEvents } from '../../core/events/event-bus.js';
import { CONNECTIVITY_CHANGED } from '../../core/events/connectivity.js';

/**
 * @typedef {{
 *   network: 'online' | 'offline',
 *   api: 'unknown' | 'checking' | 'ok' | 'down',
 *   uptimeSeconds: number | null,
 *   checkedAt: Date | null,
 * }} SystemStatus
 */

const DEFAULT_INTERVAL_MS = 60_000;

/**
 * Small observable store combining browser connectivity and backend
 * reachability. Used by the top-bar indicator and the dashboard.
 *
 * Polls `/health` on an interval only while the tab is visible, and
 * re-checks immediately when the browser comes back online or the tab
 * regains visibility. `navigator.onLine === true` only means "has a network
 * interface", so the API check is what actually tells a cashier whether the
 * server is reachable.
 *
 * @param {{
 *   getHealth: () => Promise<{ uptimeSeconds: number }>,
 *   intervalMs?: number,
 *   initialOnline?: boolean,
 * }} options
 */
export function createSystemStatus(options) {
  /** @type {SystemStatus} */
  let state = {
    network: (options.initialOnline ?? navigator.onLine) ? 'online' : 'offline',
    api: 'unknown',
    uptimeSeconds: null,
    checkedAt: null,
  };
  /** @type {Set<(state: SystemStatus) => void>} */
  const listeners = new Set();
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let interval;
  let inFlight = /** @type {Promise<void> | null} */ (null);

  /** @param {Partial<SystemStatus>} patch */
  const setState = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener(state));
  };

  const refresh = () => {
    if (inFlight) return inFlight;
    if (state.network === 'offline') {
      setState({ api: 'down', checkedAt: new Date() });
      return Promise.resolve();
    }
    setState({ api: state.api === 'unknown' ? 'checking' : state.api });
    inFlight = options
      .getHealth()
      .then((health) =>
        setState({ api: 'ok', uptimeSeconds: health.uptimeSeconds, checkedAt: new Date() }),
      )
      .catch(() => setState({ api: 'down', uptimeSeconds: null, checkedAt: new Date() }))
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const unsubscribeConnectivity = appEvents.on(CONNECTIVITY_CHANGED, (online) => {
    setState({ network: online ? 'online' : 'offline' });
    void refresh();
  });

  const onVisibility = () => {
    if (document.visibilityState === 'visible') void refresh();
  };

  return {
    getState: () => state,
    refresh,

    /**
     * @param {(state: SystemStatus) => void} listener
     * @returns {() => void}
     */
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },

    start() {
      void refresh();
      interval = setInterval(() => {
        if (document.visibilityState === 'visible') void refresh();
      }, options.intervalMs ?? DEFAULT_INTERVAL_MS);
      document.addEventListener('visibilitychange', onVisibility);
    },

    destroy() {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribeConnectivity();
      listeners.clear();
    },
  };
}

/** @typedef {ReturnType<typeof createSystemStatus>} SystemStatusStore */

/**
 * Single human-readable summary used by indicators.
 *
 * @param {SystemStatus} state
 * @returns {{ label: string, tone: 'success' | 'warning' | 'danger' | 'neutral', detail: string }}
 */
export function describeSystemStatus(state) {
  if (state.network === 'offline') {
    return {
      label: 'Offline',
      tone: 'warning',
      detail: 'This device has no network connection.',
    };
  }
  if (state.api === 'down') {
    return {
      label: 'Server unreachable',
      tone: 'danger',
      detail: 'The device is online but cannot reach the RetailOS server.',
    };
  }
  if (state.api === 'ok') {
    return { label: 'Online', tone: 'success', detail: 'Connected to the RetailOS server.' };
  }
  return {
    label: 'Connecting…',
    tone: 'neutral',
    detail: 'Checking the connection to the server.',
  };
}
