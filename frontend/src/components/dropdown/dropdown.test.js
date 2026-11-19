import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDropdown } from './dropdown.js';

const key = (target, name) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
  );

function setup(items) {
  const trigger = document.createElement('button');
  trigger.textContent = 'Actions';
  const dropdown = createDropdown({ trigger, items });
  document.body.append(dropdown.el);
  const menu = dropdown.el.querySelector('[role="menu"]');
  return { trigger, dropdown, menu };
}

afterEach(() => document.body.replaceChildren());

describe('dropdown menu', () => {
  it('wires ARIA between trigger and menu', () => {
    const { trigger, menu } = setup([{ label: 'Edit' }]);
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-controls')).toBe(menu.id);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(menu.hidden).toBe(true);
  });

  it('opens with ArrowDown, moves focus with arrows (skipping disabled), and wraps', () => {
    const { trigger, menu } = setup([
      { label: 'Edit' },
      { label: 'Export', disabled: true },
      'separator',
      { label: 'Delete' },
    ]);
    key(trigger, 'ArrowDown');
    expect(menu.hidden).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.textContent).toBe('Edit');

    key(menu, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Delete');
    key(menu, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Edit');
    key(menu, 'End');
    expect(document.activeElement?.textContent).toBe('Delete');
  });

  it('selects an item, closes and returns focus to the trigger', () => {
    const onSelect = vi.fn();
    const { trigger, menu } = setup([{ label: 'Edit', onSelect }]);
    trigger.click();
    /** @type {HTMLElement} */ (menu.querySelector('[role="menuitem"]')).click();
    expect(onSelect).toHaveBeenCalledOnce();
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Escape and on outside pointer down', () => {
    const { trigger, dropdown, menu } = setup([{ label: 'Edit' }]);
    trigger.click();
    key(menu, 'Escape');
    expect(dropdown.isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(dropdown.isOpen()).toBe(false);
  });

  it('renders checkable items as menuitemradio with aria-checked', () => {
    const { trigger, menu } = setup([
      { label: 'Light', checked: true },
      { label: 'Dark', checked: false },
    ]);
    trigger.click();
    const radios = menu.querySelectorAll('[role="menuitemradio"]');
    expect([...radios].map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(document.activeElement?.textContent).toBe('Light');
  });
});
