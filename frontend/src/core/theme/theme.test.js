import { describe, expect, it, vi } from 'vitest';
import themeInitScript from '../../../public/theme-init.js?raw';
import { THEME_STORAGE_KEY, createThemeController, normalizePreference } from './theme.js';

function memoryStorage(initial) {
  const data = new Map(initial === undefined ? [] : [[THEME_STORAGE_KEY, initial]]);
  return { get: (key) => data.get(key), set: (key, value) => data.set(key, value), data };
}

function fakeMedia(matches) {
  const listeners = new Set();
  return {
    matches,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    change(next) {
      this.matches = next;
      listeners.forEach((listener) => listener());
    },
  };
}

describe('theme controller', () => {
  it('defaults to the system preference', () => {
    const root = document.createElement('html');
    const theme = createThemeController({ storage: memoryStorage(), root, media: fakeMedia(true) });
    expect(theme.getPreference()).toBe('system');
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
  });

  it('follows OS changes only while on "system"', () => {
    const root = document.createElement('html');
    const media = fakeMedia(false);
    const theme = createThemeController({ storage: memoryStorage(), root, media });
    media.change(true);
    expect(root.dataset.theme).toBe('dark');

    theme.setPreference('light');
    media.change(true);
    expect(root.dataset.theme).toBe('light');
  });

  it('persists explicit choices and notifies subscribers', () => {
    const storage = memoryStorage();
    const root = document.createElement('html');
    const theme = createThemeController({ storage, root, media: fakeMedia(false) });
    const listener = vi.fn();
    theme.subscribe(listener);

    theme.setPreference('dark');
    expect(storage.data.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
    expect(listener).toHaveBeenCalledWith({ preference: 'dark', theme: 'dark' });
  });

  it('ignores corrupt stored values', () => {
    expect(normalizePreference('purple')).toBe('system');
    const theme = createThemeController({
      storage: memoryStorage('purple'),
      root: document.createElement('html'),
      media: null,
    });
    expect(theme.getPreference()).toBe('system');
    expect(theme.getTheme()).toBe('light');
  });

  it('uses the same storage key as the pre-paint script in public/theme-init.js', () => {
    expect(themeInitScript).toContain(`'retailos:${THEME_STORAGE_KEY}'`);
  });
});
