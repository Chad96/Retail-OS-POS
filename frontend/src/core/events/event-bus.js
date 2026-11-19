/**
 * Minimal synchronous pub/sub used to decouple core services (connectivity,
 * sync, auth) from the UI modules that react to them.
 */
export function createEventBus() {
  const listeners = new Map();

  return {
    /**
     * @param {string} eventName
     * @param {(payload?: unknown) => void} listener
     * @returns {() => void} unsubscribe
     */
    on(eventName, listener) {
      if (!listeners.has(eventName)) {
        listeners.set(eventName, new Set());
      }
      listeners.get(eventName).add(listener);
      return () => listeners.get(eventName)?.delete(listener);
    },

    /**
     * @param {string} eventName
     * @param {unknown} [payload]
     */
    emit(eventName, payload) {
      listeners.get(eventName)?.forEach((listener) => listener(payload));
    },
  };
}

export const appEvents = createEventBus();
