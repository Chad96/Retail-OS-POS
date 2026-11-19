import { createButton } from '../../components/button/button.js';
import { createDropdown } from '../../components/dropdown/dropdown.js';
import { icon } from '../../components/icon/icon.js';

/** @type {Record<import('../../core/theme/theme.js').ThemePreference, { label: string, icon: 'monitor' | 'sun' | 'moon' }>} */
const OPTIONS = {
  system: { label: 'System', icon: 'monitor' },
  light: { label: 'Light', icon: 'sun' },
  dark: { label: 'Dark', icon: 'moon' },
};

/**
 * Icon button + menu for choosing light / dark / system appearance.
 *
 * @param {import('../../core/theme/theme.js').ThemeController} theme
 * @param {{ align?: 'start' | 'end' }} [options]
 */
export function createThemeMenu(theme, options = {}) {
  const trigger = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Change theme', icon: 'sun', iconOnly: true, variant: 'ghost' })
  );

  const syncTriggerIcon = () => {
    const current = OPTIONS[theme.getTheme() === 'dark' ? 'dark' : 'light'];
    trigger.querySelector('.btn__icon')?.replaceChildren(icon(current.icon, { size: 16 }));
  };

  const dropdown = createDropdown({
    trigger,
    align: options.align ?? 'end',
    label: 'Theme',
    items: () => [
      { heading: 'Appearance' },
      ...Object.entries(OPTIONS).map(([value, option]) => ({
        label: option.label,
        icon: option.icon,
        checked: theme.getPreference() === value,
        onSelect: () =>
          theme.setPreference(
            /** @type {import('../../core/theme/theme.js').ThemePreference} */ (value),
          ),
      })),
    ],
  });

  syncTriggerIcon();
  const unsubscribe = theme.subscribe(syncTriggerIcon);

  return {
    el: dropdown.el,
    destroy: () => {
      unsubscribe();
      dropdown.destroy();
    },
  };
}
