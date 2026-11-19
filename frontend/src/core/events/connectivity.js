import { appEvents } from './event-bus.js';

/** Emitted with a boolean `online` payload whenever connectivity changes. */
export const CONNECTIVITY_CHANGED = 'connectivity:changed';

export function initConnectivityWatcher() {
  const emitStatus = () => appEvents.emit(CONNECTIVITY_CHANGED, navigator.onLine);

  window.addEventListener('online', emitStatus);
  window.addEventListener('offline', emitStatus);

  return navigator.onLine;
}
