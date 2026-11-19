import { createButton } from '../button/button.js';
import { h } from '../../core/dom/h.js';
import { createModal } from './modal.js';

/**
 * Asks the user to confirm an action. Resolves `true` only when the confirm
 * button is pressed; Escape, backdrop click, close and cancel all resolve
 * `false`.
 *
 * For `tone: 'danger'` the Cancel button receives initial focus so that an
 * accidental Enter press never triggers a destructive action.
 *
 * @param {{
 *   title: string,
 *   message: string,
 *   confirmLabel?: string,
 *   cancelLabel?: string,
 *   tone?: 'default' | 'danger',
 * }} options
 * @returns {Promise<boolean>}
 */
export function confirmDialog(options) {
  const danger = options.tone === 'danger';

  const cancelButton = createButton({
    label: options.cancelLabel ?? 'Cancel',
    variant: 'secondary',
    onClick: () => modal.close('cancel'),
  });
  const confirmButton = createButton({
    label: options.confirmLabel ?? 'Confirm',
    variant: danger ? 'danger' : 'primary',
    onClick: () => modal.close('confirm'),
  });

  const modal = createModal({
    title: options.title,
    size: 'sm',
    content: h('p', { class: 'text-muted' }, options.message),
    footer: [cancelButton, confirmButton],
    initialFocus: danger ? cancelButton : confirmButton,
  });
  modal.el.setAttribute('role', 'alertdialog');

  return modal.open().then((result) => result === 'confirm');
}
