import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTabs } from './tabs.js';

afterEach(() => document.body.replaceChildren());

function setup(onChange = vi.fn()) {
  const renders = {
    a: vi.fn(() => 'Panel A'),
    b: vi.fn(() => 'Panel B'),
    c: vi.fn(() => 'Panel C'),
  };
  const tabs = createTabs({
    label: 'Sections',
    onChange,
    tabs: [
      { id: 'a', label: 'A', render: renders.a },
      { id: 'b', label: 'B', render: renders.b },
      { id: 'c', label: 'C', render: renders.c },
    ],
  });
  document.body.append(tabs.el);
  const tabEls = [...tabs.el.querySelectorAll('[role="tab"]')];
  return { tabs, tabEls, renders, onChange };
}

describe('tabs', () => {
  it('selects the first tab by default with roving tabindex and lazy panels', () => {
    const { tabEls, renders, onChange } = setup();
    expect(tabEls.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabEls.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    expect(renders.a).toHaveBeenCalledOnce();
    expect(renders.b).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    const panel = document.getElementById(tabEls[0].getAttribute('aria-controls'));
    expect(panel?.getAttribute('aria-labelledby')).toBe(tabEls[0].id);
    expect(panel?.textContent).toBe('Panel A');
  });

  it('arrow keys move selection and focus, wrapping around', () => {
    const { tabEls, onChange } = setup();
    const tablist = tabEls[0].parentElement;
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(tabEls[2]);
    expect(tabEls[2].getAttribute('aria-selected')).toBe('true');
    expect(onChange).toHaveBeenLastCalledWith('c');

    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(tabEls[0]);
  });

  it('renders each panel only once', () => {
    const { tabs, renders } = setup();
    tabs.select('b');
    tabs.select('a');
    tabs.select('b');
    expect(renders.b).toHaveBeenCalledOnce();
  });
});
