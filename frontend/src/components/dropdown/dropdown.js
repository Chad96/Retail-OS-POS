import { h, uniqueId } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './dropdown.css';

/**
 * @typedef {{
 *   label: string,
 *   icon?: import('../icon/icon.js').IconName,
 *   onSelect?: () => void,
 *   checked?: boolean,
 *   danger?: boolean,
 *   disabled?: boolean,
 *   shortcut?: string,
 * }} DropdownItem
 * @typedef {DropdownItem | 'separator' | { heading: string }} DropdownEntry
 */

/**
 * Accessible menu button (WAI-ARIA menu pattern): the trigger toggles a
 * `role="menu"`; arrow keys / Home / End move focus, Enter/Space selects,
 * Escape closes and returns focus to the trigger, Tab and outside clicks close.
 *
 * Items with a boolean `checked` render as `menuitemradio` (e.g. theme picker).
 *
 * @param {{
 *   trigger: HTMLButtonElement,
 *   items: DropdownEntry[] | (() => DropdownEntry[]),
 *   align?: 'start' | 'end',
 *   placement?: 'bottom' | 'top',
 *   label?: string,
 *   className?: string,
 * }} options
 */
export function createDropdown(options) {
  const { trigger } = options;
  const menuId = uniqueId('menu');
  const menu = h('div', {
    class: [
      'dropdown__menu',
      `dropdown__menu--${options.align ?? 'start'}`,
      `dropdown__menu--${options.placement ?? 'bottom'}`,
    ],
    id: menuId,
    role: 'menu',
    'aria-label': options.label,
    hidden: true,
  });

  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', menuId);

  const root = h('div', { class: ['dropdown', options.className] }, trigger, menu);
  let isOpen = false;

  /** @returns {HTMLElement[]} */
  const focusableItems = () =>
    /** @type {HTMLElement[]} */ ([
      ...menu.querySelectorAll('[role^="menuitem"]:not([aria-disabled="true"])'),
    ]);

  const renderItems = () => {
    const entries = typeof options.items === 'function' ? options.items() : options.items;
    menu.replaceChildren(
      ...entries.map((entry) => {
        if (entry === 'separator')
          return h('div', { class: 'dropdown__separator', role: 'separator' });
        if ('heading' in entry)
          return h('div', { class: 'dropdown__heading', role: 'presentation' }, entry.heading);
        return renderItem(entry);
      }),
    );
  };

  /** @param {DropdownItem} item */
  const renderItem = (item) => {
    const isRadio = typeof item.checked === 'boolean';
    const el = h(
      'button',
      {
        type: 'button',
        class: ['dropdown__item', { 'dropdown__item--danger': item.danger }],
        role: isRadio ? 'menuitemradio' : 'menuitem',
        'aria-checked': isRadio ? String(item.checked) : undefined,
        'aria-disabled': item.disabled ? 'true' : undefined,
        tabindex: '-1',
        onClick: () => {
          if (item.disabled) return;
          close({ restoreFocus: true });
          item.onSelect?.();
        },
      },
      item.icon ? icon(item.icon, { size: 16 }) : null,
      h('span', { class: 'dropdown__item-label' }, item.label),
      item.shortcut ? h('kbd', null, item.shortcut) : null,
      isRadio && item.checked
        ? h('span', { class: 'dropdown__check' }, icon('check', { size: 15 }))
        : null,
    );
    return el;
  };

  /** @param {'first' | 'last' | 'checked'} [focusTarget] */
  const open = (focusTarget = 'first') => {
    if (isOpen) return;
    renderItems();
    isOpen = true;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    root.classList.add('is-open');
    document.addEventListener('pointerdown', onOutsidePointer, true);

    const items = focusableItems();
    const checked = items.find((item) => item.getAttribute('aria-checked') === 'true');
    const target =
      focusTarget === 'last'
        ? items.at(-1)
        : focusTarget === 'checked' && checked
          ? checked
          : items[0];
    target?.focus();
  };

  /** @param {{ restoreFocus?: boolean }} [closeOptions] */
  const close = (closeOptions = {}) => {
    if (!isOpen) return;
    isOpen = false;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    root.classList.remove('is-open');
    document.removeEventListener('pointerdown', onOutsidePointer, true);
    if (closeOptions.restoreFocus) trigger.focus();
  };

  /** @param {PointerEvent} event */
  const onOutsidePointer = (event) => {
    if (!root.contains(/** @type {Node} */ (event.target))) close();
  };

  trigger.addEventListener('click', () => (isOpen ? close() : open('checked')));
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      open('first');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      open('last');
    }
  });

  menu.addEventListener('keydown', (event) => {
    const items = focusableItems();
    const index = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        items[(index + 1) % items.length]?.focus();
        break;
      case 'ArrowUp':
        event.preventDefault();
        items[(index - 1 + items.length) % items.length]?.focus();
        break;
      case 'Home':
        event.preventDefault();
        items[0]?.focus();
        break;
      case 'End':
        event.preventDefault();
        items.at(-1)?.focus();
        break;
      case 'Escape':
        event.preventDefault();
        close({ restoreFocus: true });
        break;
      case 'Tab':
        close();
        break;
      default:
    }
  });

  return {
    el: root,
    open,
    close,
    isOpen: () => isOpen,
    /** Re-render items (e.g. after the checked option changes). */
    refresh: () => {
      if (isOpen) renderItems();
    },
    destroy: () => close(),
  };
}
