import { describe, expect, it, vi } from 'vitest';
import { createButton, setButtonLoading } from './button.js';

describe('createButton()', () => {
  it('creates a type="button" by default so it never submits forms accidentally', () => {
    const button = createButton({ label: 'Save' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.textContent).toBe('Save');
  });

  it('uses the label as the accessible name for icon-only buttons', () => {
    const button = createButton({ label: 'Delete product', icon: 'trash-2', iconOnly: true });
    expect(button.getAttribute('aria-label')).toBe('Delete product');
    expect(button.querySelector('.btn__label')).toBeNull();
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('requires a label', () => {
    expect(() => createButton({ label: '' })).toThrow(/label/);
  });

  it('renders links when href is given', () => {
    const link = createButton({ label: 'Open till', href: '/pos' });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/pos');
    expect(link.hasAttribute('type')).toBe(false);
  });

  it('loading state blocks clicks and restores the previous disabled state', () => {
    const onClick = vi.fn();
    const button = /** @type {HTMLButtonElement} */ (createButton({ label: 'Pay', onClick }));
    setButtonLoading(button, true);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    button.click();
    expect(onClick).not.toHaveBeenCalled();

    setButtonLoading(button, false);
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute('aria-busy')).toBe(false);

    const disabled = /** @type {HTMLButtonElement} */ (
      createButton({ label: 'X', disabled: true })
    );
    setButtonLoading(disabled, true);
    setButtonLoading(disabled, false);
    expect(disabled.disabled).toBe(true);
  });
});
