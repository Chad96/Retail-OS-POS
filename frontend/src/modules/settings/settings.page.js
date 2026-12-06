import { h } from '../../core/dom/h.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTabs } from '../../components/tabs/tabs.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { icon } from '../../components/icon/icon.js';
import { toast } from '../../components/toast/toast.js';
import { createBusinessSection } from './business-section.js';
import { createOfflineSection } from './offline-section.js';
import { createVatSection } from './vat-section.js';
import './settings.css';

const TAB_PARAM = 'tab';

/** @type {import('../../app/page.js').Page} */
export default {
  render(outlet, ctx) {
    const cleanups = /** @type {Array<() => void>} */ ([]);

    const tabs = createTabs({
      label: 'Settings sections',
      selected: ctx.query.get(TAB_PARAM) ?? 'appearance',
      // Keep the selected tab in the URL so it survives reloads and can be linked.
      onChange: (id) => {
        const url = new URL(window.location.href);
        url.searchParams.set(TAB_PARAM, id);
        window.history.replaceState(null, '', url);
      },
      tabs: [
        {
          id: 'appearance',
          label: 'Appearance',
          icon: 'sun',
          render: () => {
            const section = createAppearanceSection(ctx.services.theme);
            cleanups.push(section.destroy);
            return section.el;
          },
        },
        {
          id: 'business',
          label: 'Business',
          icon: 'store',
          render: () => createBusinessSection({ workspace: ctx.services.workspace }),
        },
        {
          id: 'vat',
          label: 'VAT',
          icon: 'receipt',
          render: () => createVatSection({ workspace: ctx.services.workspace }),
        },
        {
          id: 'offline',
          label: 'Offline',
          icon: 'wifi-off',
          render: () => {
            const section = createOfflineSection({
              workspace: ctx.services.workspace,
              offline: ctx.services.offline,
            });
            cleanups.push(section.destroy);
            return section.el;
          },
        },
        {
          id: 'hardware',
          label: 'Hardware',
          icon: 'keyboard',
          render: () =>
            placeholder(
              'scan-barcode',
              'Scanners, printers and cash drawers',
              'Scanner suffix/timeout settings and receipt printer setup arrive with hardware integration in Phase 10.',
            ),
        },
      ],
    });

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Settings',
          description: 'Preferences for this device and your business.',
        }),
        tabs.el,
      ),
    );

    return () => cleanups.forEach((cleanup) => cleanup());
  },
};

/**
 * @param {import('../../components/icon/icon.js').IconName} iconName
 * @param {string} title
 * @param {string} description
 */
function placeholder(iconName, title, description) {
  return h(
    'div',
    { class: 'surface' },
    createEmptyState({ icon: iconName, title, description, headingLevel: 'h2' }),
  );
}

const THEME_CHOICES = /** @type {const} */ ([
  {
    value: 'system',
    label: 'Match device',
    detail: 'Follows your operating system setting',
    icon: 'monitor',
  },
  { value: 'light', label: 'Light', detail: 'Best for bright shop floors', icon: 'sun' },
  { value: 'dark', label: 'Dark', detail: 'Easier on the eyes in low light', icon: 'moon' },
]);

/** @param {import('../../core/theme/theme.js').ThemeController} theme */
function createAppearanceSection(theme) {
  /** @type {HTMLInputElement[]} */
  const radios = [];

  const options = THEME_CHOICES.map((choice) => {
    const radio = /** @type {HTMLInputElement} */ (
      h('input', {
        type: 'radio',
        name: 'theme-preference',
        value: choice.value,
        class: 'theme-choice__input',
        onChange: () => {
          theme.setPreference(choice.value);
          toast.success('Appearance updated', {
            message: `${choice.label} theme applied on this device.`,
            duration: 2500,
          });
        },
      })
    );
    radios.push(radio);
    return h(
      'label',
      { class: 'theme-choice' },
      radio,
      h(
        'span',
        {
          class: ['theme-choice__preview', `theme-choice__preview--${choice.value}`],
          'aria-hidden': 'true',
        },
        h('span', { class: 'theme-choice__preview-bar' }),
        h('span', { class: 'theme-choice__preview-line' }),
        h('span', { class: 'theme-choice__preview-line theme-choice__preview-line--short' }),
      ),
      h(
        'span',
        { class: 'theme-choice__text' },
        h('span', { class: 'theme-choice__label' }, icon(choice.icon, { size: 16 }), choice.label),
        h('span', { class: 'theme-choice__detail' }, choice.detail),
      ),
    );
  });

  const sync = () => {
    const preference = theme.getPreference();
    radios.forEach((radio) => {
      radio.checked = radio.value === preference;
    });
  };
  sync();
  const unsubscribe = theme.subscribe(sync);

  const el = h(
    'section',
    { class: 'surface', 'aria-labelledby': 'appearance-title' },
    h(
      'div',
      { class: 'surface__header' },
      h(
        'div',
        null,
        h('h2', { class: 'surface__title', id: 'appearance-title' }, 'Theme'),
        h('p', { class: 'text-muted' }, 'Saved on this device only.'),
      ),
    ),
    h(
      'div',
      { class: 'surface__body' },
      h(
        'fieldset',
        { class: 'theme-choices' },
        h('legend', { class: 'sr-only' }, 'Theme'),
        options,
      ),
    ),
  );

  return { el, destroy: unsubscribe };
}
