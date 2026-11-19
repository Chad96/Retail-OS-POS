import { createDialogBase } from './dialog-base.js';

/**
 * Full-height side sheet, used for detail/edit panels and the mobile
 * navigation menu.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   content?: import('../../core/dom/h.js').Child,
 *   footer?: import('../../core/dom/h.js').Child,
 *   side?: 'right' | 'left',
 *   width?: string,
 *   dismissible?: boolean,
 *   className?: string,
 *   initialFocus?: HTMLElement | (() => HTMLElement | null),
 *   onClose?: (result: string) => void,
 * }} options
 */
export function createDrawer(options) {
  const drawer = createDialogBase({
    ...options,
    variant: 'drawer',
    className: [`overlay--${options.side ?? 'right'}`, options.className].filter(Boolean).join(' '),
  });
  if (options.width) drawer.el.style.setProperty('--drawer-w', options.width);
  return drawer;
}
