import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModal } from './modal.js';
import { createDrawer } from './drawer.js';
import { confirmDialog } from './confirm.js';

const pressEscape = (dialog) =>
  dialog.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );

/** Escape closes via the native `cancel` event where showModal exists, else via keydown. */
const escape = (dialog) => {
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  if (dialog.isConnected) pressEscape(dialog);
};

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.classList.remove('has-open-dialog');
});

describe('modal', () => {
  it('is labelled by its title and described by its description', async () => {
    const modal = createModal({ title: 'Add note', description: 'Printed on receipt' });
    void modal.open();
    const dialog = modal.el;
    const title = document.getElementById(dialog.getAttribute('aria-labelledby'));
    const description = document.getElementById(dialog.getAttribute('aria-describedby'));
    expect(title?.textContent).toBe('Add note');
    expect(description?.textContent).toBe('Printed on receipt');
    modal.close();
  });

  it('moves focus inside on open and restores it on close', async () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();

    const input = document.createElement('input');
    const modal = createModal({ title: 'Edit', content: input });
    void modal.open();
    expect(document.activeElement).toBe(input);
    expect(document.documentElement.classList.contains('has-open-dialog')).toBe(true);

    modal.close('done');
    expect(document.activeElement).toBe(trigger);
    expect(modal.el.isConnected).toBe(false);
    expect(document.documentElement.classList.contains('has-open-dialog')).toBe(false);
  });

  it('resolves open() with the close result and calls onClose', async () => {
    const onClose = vi.fn();
    const modal = createModal({ title: 'Confirm', onClose });
    const result = modal.open();
    modal.close('save');
    await expect(result).resolves.toBe('save');
    expect(onClose).toHaveBeenCalledWith('save');
  });

  it('dismisses on Escape and backdrop click, unless non-dismissible', async () => {
    const modal = createModal({ title: 'Dismissible' });
    const closed = modal.open();
    escape(modal.el);
    await expect(closed).resolves.toBe('dismiss');

    const backdrop = createModal({ title: 'Backdrop' });
    const backdropClosed = backdrop.open();
    backdrop.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await expect(backdropClosed).resolves.toBe('dismiss');

    const locked = createModal({ title: 'Locked', dismissible: false });
    void locked.open();
    escape(locked.el);
    locked.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(locked.isOpen()).toBe(true);
    expect(locked.el.querySelector('.overlay__close')).toBeNull();
    locked.close();
  });
});

describe('drawer', () => {
  it('applies side and width', () => {
    const drawer = createDrawer({ title: 'Menu', side: 'left', width: '18rem' });
    expect(drawer.el.classList.contains('overlay--left')).toBe(true);
    expect(drawer.el.style.getPropertyValue('--drawer-w')).toBe('18rem');
  });
});

describe('confirmDialog()', () => {
  it('resolves true only for the confirm button', async () => {
    const confirmed = confirmDialog({
      title: 'Park sale?',
      message: 'Resume later.',
      confirmLabel: 'Park',
    });
    const dialog = document.querySelector('dialog');
    expect(dialog?.getAttribute('role')).toBe('alertdialog');
    [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Park')?.click();
    await expect(confirmed).resolves.toBe(true);

    const cancelled = confirmDialog({ title: 'Park sale?', message: 'Resume later.' });
    escape(document.querySelector('dialog'));
    await expect(cancelled).resolves.toBe(false);
  });

  it('focuses Cancel first for destructive confirmations', () => {
    void confirmDialog({ title: 'Void sale?', message: 'Cannot be undone.', tone: 'danger' });
    expect(document.activeElement?.textContent).toBe('Cancel');
    document.querySelector('dialog .overlay__close')?.dispatchEvent(new MouseEvent('click'));
  });
});
