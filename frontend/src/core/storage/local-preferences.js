const STORAGE_PREFIX = 'retailos:';

/**
 * Thin wrapper around localStorage for small, non-sensitive UI preferences
 * (theme choice, last-used branch, etc). This is NOT the offline business
 * data store - the durable IndexedDB/Dexie transaction queue and product
 * cache are Phase 9 work (see docs/architecture/pwa-foundation.md).
 */
export const localPreferences = {
  /** @param {string} key */
  get(key) {
    try {
      const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
      return raw ? JSON.parse(raw) : undefined;
    } catch {
      return undefined;
    }
  },

  /**
   * @param {string} key
   * @param {unknown} value
   */
  set(key, value) {
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    } catch {
      // Storage can be unavailable (private browsing, quota). Preferences
      // are non-critical, so fail silently rather than breaking the app.
    }
  },
};
