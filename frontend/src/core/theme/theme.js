import { localPreferences } from '../storage/local-preferences.js';

/**
 * Theme handling.
 *
 * The user picks a *preference* ('system' | 'light' | 'dark'); the app always
 * renders a *resolved* theme ('light' | 'dark') written to
 * `<html data-theme>`. CSS only ever keys off `[data-theme='dark']`.
 *
 * `public/theme-init.js` performs the same resolution synchronously before
 * first paint (to avoid a light flash for dark-mode users). It reads the same
 * storage key — keep THEME_STORAGE_KEY in sync with that file; a unit test
 * guards this.
 */

export const THEME_PREFERENCES = /** @type {const} */ (['system', 'light', 'dark']);

/** Key passed to localPreferences (which adds the `retailos:` prefix). */
export const THEME_STORAGE_KEY = 'theme';

/** @typedef {'system' | 'light' | 'dark'} ThemePreference */
/** @typedef {'light' | 'dark'} ResolvedTheme */

/**
 * @param {unknown} value
 * @returns {ThemePreference}
 */
export function normalizePreference(value) {
  return THEME_PREFERENCES.includes(/** @type {ThemePreference} */ (value))
    ? /** @type {ThemePreference} */ (value)
    : 'system';
}

/**
 * @param {{
 *   storage?: { get(key: string): unknown, set(key: string, value: unknown): void },
 *   root?: HTMLElement,
 *   media?: MediaQueryList | null,
 * }} [options]
 */
export function createThemeController(options = {}) {
  const storage = options.storage ?? localPreferences;
  const root = options.root ?? document.documentElement;
  const media =
    options.media !== undefined
      ? options.media
      : (window.matchMedia?.('(prefers-color-scheme: dark)') ?? null);

  /** @type {Set<(state: { preference: ThemePreference, theme: ResolvedTheme }) => void>} */
  const listeners = new Set();
  let preference = normalizePreference(storage.get(THEME_STORAGE_KEY));

  /** @returns {ResolvedTheme} */
  const resolve = () => {
    if (preference === 'system') return media?.matches ? 'dark' : 'light';
    return preference;
  };

  const apply = () => {
    const theme = resolve();
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    syncThemeColorMeta(root);
    const state = { preference, theme };
    listeners.forEach((listener) => listener(state));
  };

  const onSystemChange = () => {
    if (preference === 'system') apply();
  };
  media?.addEventListener?.('change', onSystemChange);

  apply();

  return {
    /** @returns {ThemePreference} */
    getPreference: () => preference,
    /** @returns {ResolvedTheme} */
    getTheme: resolve,

    /** @param {ThemePreference} next */
    setPreference(next) {
      preference = normalizePreference(next);
      storage.set(THEME_STORAGE_KEY, preference);
      apply();
    },

    /**
     * @param {(state: { preference: ThemePreference, theme: ResolvedTheme }) => void} listener
     * @returns {() => void} unsubscribe
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    destroy() {
      media?.removeEventListener?.('change', onSystemChange);
      listeners.clear();
    },
  };
}

/** @typedef {ReturnType<typeof createThemeController>} ThemeController */

/**
 * Keeps the browser/OS chrome colour (mobile address bar, installed PWA
 * title bar) matched to the active theme's surface colour.
 *
 * @param {HTMLElement} root
 */
function syncThemeColorMeta(root) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const surface = getComputedStyle(root).getPropertyValue('--color-surface').trim();
  if (surface) meta.setAttribute('content', surface);
}
