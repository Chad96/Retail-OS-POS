import { h, appendChildren, uniqueId } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './tabs.css';

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   icon?: import('../icon/icon.js').IconName,
 *   render: () => import('../../core/dom/h.js').Child,
 * }} TabDefinition
 */

/**
 * WAI-ARIA tabs with roving tabindex and automatic activation:
 * Left/Right (and Home/End) move between tabs. Panels render lazily on first
 * activation and are kept afterwards so their state survives tab switches.
 *
 * @param {{
 *   label: string,
 *   tabs: TabDefinition[],
 *   selected?: string,
 *   onChange?: (id: string) => void,
 *   className?: string,
 * }} options
 */
export function createTabs(options) {
  const baseId = uniqueId('tabs');
  /** @type {Map<string, { tab: HTMLButtonElement, panel: HTMLElement, rendered: boolean, def: TabDefinition }>} */
  const entries = new Map();

  const tablist = h('div', { class: 'tabs__list', role: 'tablist', 'aria-label': options.label });
  const panels = h('div', { class: 'tabs__panels' });

  for (const def of options.tabs) {
    const tabId = `${baseId}-tab-${def.id}`;
    const panelId = `${baseId}-panel-${def.id}`;
    const tab = /** @type {HTMLButtonElement} */ (
      h(
        'button',
        {
          type: 'button',
          class: 'tabs__tab',
          role: 'tab',
          id: tabId,
          'aria-controls': panelId,
          'aria-selected': 'false',
          tabindex: '-1',
          dataset: { tab: def.id },
          onClick: () => select(def.id),
        },
        def.icon ? icon(def.icon, { size: 16 }) : null,
        def.label,
      )
    );
    const panel = h('div', {
      class: 'tabs__panel',
      role: 'tabpanel',
      id: panelId,
      'aria-labelledby': tabId,
      tabindex: '0',
      hidden: true,
    });
    tablist.append(tab);
    panels.append(panel);
    entries.set(def.id, { tab, panel, rendered: false, def });
  }

  /** @type {string | null} */
  let selectedId = null;

  /**
   * @param {string} id
   * @param {{ focus?: boolean, silent?: boolean }} [selectOptions]
   */
  const select = (id, selectOptions = {}) => {
    const entry = entries.get(id);
    if (!entry || id === selectedId) {
      if (entry && selectOptions.focus) entry.tab.focus();
      return;
    }

    for (const [otherId, other] of entries) {
      const isSelected = otherId === id;
      other.tab.setAttribute('aria-selected', String(isSelected));
      other.tab.tabIndex = isSelected ? 0 : -1;
      other.panel.hidden = !isSelected;
    }

    if (!entry.rendered) {
      appendChildren(entry.panel, [entry.def.render()]);
      entry.rendered = true;
    }

    selectedId = id;
    if (selectOptions.focus) entry.tab.focus();
    if (!selectOptions.silent) options.onChange?.(id);
  };

  tablist.addEventListener('keydown', (event) => {
    const ids = [...entries.keys()];
    const index = selectedId ? ids.indexOf(selectedId) : 0;
    /** @type {number | null} */
    let next = null;
    if (event.key === 'ArrowRight') next = (index + 1) % ids.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + ids.length) % ids.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = ids.length - 1;
    if (next === null) return;
    event.preventDefault();
    select(ids[next], { focus: true });
  });

  select(options.selected ?? options.tabs[0]?.id, { silent: true });

  return {
    el: h('div', { class: ['tabs', options.className] }, tablist, panels),
    select,
    getSelected: () => selectedId,
  };
}
