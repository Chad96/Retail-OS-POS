// Runs synchronously in <head>, before first paint, so users who chose (or
// whose OS prefers) dark mode never see a flash of the light theme.
// Must stay tiny and dependency-free. Mirrors the resolution logic in
// src/core/theme/theme.js; the storage key 'retailos:theme' must match
// localPreferences' prefix + THEME_STORAGE_KEY (guarded by a unit test).
(function () {
  var preference = 'system';
  try {
    var stored = JSON.parse(window.localStorage.getItem('retailos:theme'));
    if (stored === 'light' || stored === 'dark' || stored === 'system') preference = stored;
  } catch {
    // Storage unavailable or corrupt: fall back to the system preference.
  }
  var theme = preference;
  if (preference === 'system') {
    theme =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
  }
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
})();
