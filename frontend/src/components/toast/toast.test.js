import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createToaster } from './toast.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('toaster', () => {
  it('uses polite status for normal toasts and alert for errors', () => {
    const toaster = createToaster();
    const info = toaster.info('Saved');
    const error = toaster.error('Payment declined');
    expect(info.el.getAttribute('role')).toBe('status');
    expect(error.el.getAttribute('role')).toBe('alert');
    expect(document.querySelector('.toaster')?.getAttribute('aria-label')).toBe('Notifications');
  });

  it('auto-dismisses after its duration, but pauses while hovered', () => {
    const toaster = createToaster();
    const { el } = toaster.success('Done', { duration: 1000 });

    vi.advanceTimersByTime(600);
    el.dispatchEvent(new Event('mouseenter'));
    vi.advanceTimersByTime(5000);
    expect(el.classList.contains('is-leaving')).toBe(false);

    el.dispatchEvent(new Event('mouseleave'));
    vi.advanceTimersByTime(399);
    expect(el.classList.contains('is-leaving')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(el.classList.contains('is-leaving')).toBe(true);
    vi.advanceTimersByTime(300);
    expect(el.isConnected).toBe(false);
  });

  it('keeps duration: 0 toasts until dismissed, and runs actions', () => {
    const onClick = vi.fn();
    const toaster = createToaster();
    const { el } = toaster.show({
      title: 'Update available',
      duration: 0,
      action: { label: 'Reload', onClick },
    });
    vi.advanceTimersByTime(60_000);
    expect(el.isConnected).toBe(true);

    /** @type {HTMLButtonElement} */ (el.querySelector('.toast__action')).click();
    expect(onClick).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(300);
    expect(el.isConnected).toBe(false);
  });

  it('caps the number of visible toasts', () => {
    const toaster = createToaster();
    for (let i = 0; i < 6; i += 1) toaster.info(`Toast ${i}`, { duration: 0 });
    const titles = [...document.querySelectorAll('.toast__title')].map((t) => t.textContent);
    expect(titles).toEqual(['Toast 2', 'Toast 3', 'Toast 4', 'Toast 5']);
  });
});
