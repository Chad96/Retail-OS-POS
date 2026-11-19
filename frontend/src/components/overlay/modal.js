import { createDialogBase } from './dialog-base.js';

/**
 * Centred modal dialog.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   content?: import('../../core/dom/h.js').Child,
 *   footer?: import('../../core/dom/h.js').Child,
 *   size?: 'sm' | 'md' | 'lg',
 *   dismissible?: boolean,
 *   initialFocus?: HTMLElement | (() => HTMLElement | null),
 *   onClose?: (result: string) => void,
 * }} options
 */
export function createModal(options) {
  return createDialogBase({
    ...options,
    variant: 'modal',
    className: `overlay--${options.size ?? 'md'}`,
  });
}
