import { h, appendChildren, uniqueId } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './overlay.css';

let openDialogCount = 0;

/**
 * Shared engine behind modals and drawers, built on the native <dialog>
 * element. `showModal()` gives us, for free and correctly: a top-layer
 * render, an inert background, focus containment and Escape handling.
 *
 * Adds: consistent header/body/footer structure, ARIA labelling, backdrop
 * click-to-dismiss, non-dismissible mode (for flows that must be completed),
 * body scroll locking, focus restoration and a promise for the close result.
 *
 * @param {{
 *   variant: 'modal' | 'drawer',
 *   title: string,
 *   description?: string,
 *   content?: import('../../core/dom/h.js').Child,
 *   footer?: import('../../core/dom/h.js').Child,
 *   dismissible?: boolean,
 *   className?: string,
 *   initialFocus?: HTMLElement | (() => HTMLElement | null),
 *   onClose?: (result: string) => void,
 * }} options
 */
export function createDialogBase(options) {
  const titleId = uniqueId('dialog-title');
  const descriptionId = options.description ? uniqueId('dialog-desc') : undefined;
  const dismissible = options.dismissible ?? true;

  const body = h('div', { class: 'overlay__body' });
  const footer = h('footer', { class: 'overlay__footer' });

  const closeButton = dismissible
    ? h(
        'button',
        {
          type: 'button',
          class: 'overlay__close',
          'aria-label': 'Close',
          onClick: () => close('dismiss'),
        },
        icon('x', { size: 18 }),
      )
    : null;

  const dialog = /** @type {HTMLDialogElement} */ (
    h(
      'dialog',
      {
        class: ['overlay', `overlay--${options.variant}`, options.className],
        'aria-labelledby': titleId,
        'aria-describedby': descriptionId,
      },
      h(
        'div',
        { class: 'overlay__panel' },
        h(
          'header',
          { class: 'overlay__header' },
          h(
            'div',
            { class: 'overlay__titles' },
            h('h2', { class: 'overlay__title', id: titleId }, options.title),
            options.description
              ? h('p', { class: 'overlay__description', id: descriptionId }, options.description)
              : null,
          ),
          closeButton,
        ),
        body,
        footer,
      ),
    )
  );

  /** @type {Element | null} */
  let returnFocusTo = null;
  let isOpen = false;
  /** @type {((result: string) => void) | null} */
  let resolveClosed = null;

  const setContent = (/** @type {import('../../core/dom/h.js').Child} */ content) => {
    body.replaceChildren();
    appendChildren(body, [content]);
  };

  const setFooter = (/** @type {import('../../core/dom/h.js').Child} */ content) => {
    footer.replaceChildren();
    appendChildren(footer, [content]);
    footer.hidden = footer.childElementCount === 0;
  };

  setContent(options.content);
  setFooter(options.footer);

  /** @returns {Promise<string>} resolves with the close result */
  const open = () => {
    if (isOpen) return Promise.resolve('already-open');
    isOpen = true;
    returnFocusTo = document.activeElement;
    if (!dialog.isConnected) document.body.append(dialog);

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');

    openDialogCount += 1;
    document.documentElement.classList.add('has-open-dialog');

    const initial =
      typeof options.initialFocus === 'function' ? options.initialFocus() : options.initialFocus;
    (initial ?? firstFocusable(body) ?? closeButton ?? dialog).focus();

    return new Promise((resolve) => {
      resolveClosed = resolve;
    });
  };

  /** @param {string} [result] */
  const close = (result = 'close') => {
    if (!isOpen) return;
    isOpen = false;
    if (dialog.open && typeof dialog.close === 'function') dialog.close();
    dialog.removeAttribute('open');
    dialog.remove();

    openDialogCount = Math.max(0, openDialogCount - 1);
    if (openDialogCount === 0) document.documentElement.classList.remove('has-open-dialog');

    if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) returnFocusTo.focus();
    options.onClose?.(result);
    resolveClosed?.(result);
    resolveClosed = null;
  };

  // Escape key: the browser fires `cancel` before closing.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (dismissible) close('dismiss');
  });

  // Clicks on the ::backdrop are dispatched to the <dialog> element itself.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && dismissible) close('dismiss');
  });

  // Fallback for environments without showModal (and old browsers): handle Escape.
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && typeof dialog.showModal !== 'function') {
      event.preventDefault();
      if (dismissible) close('dismiss');
    }
  });

  return {
    el: dialog,
    body,
    footer,
    open,
    close,
    isOpen: () => isOpen,
    setContent,
    setFooter,
    destroy: () => close('destroy'),
  };
}

/** @typedef {ReturnType<typeof createDialogBase>} DialogController */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** @param {HTMLElement} container */
function firstFocusable(container) {
  const autofocus = container.querySelector('[autofocus]');
  if (autofocus instanceof HTMLElement) return autofocus;
  const first = container.querySelector(FOCUSABLE);
  return first instanceof HTMLElement ? first : null;
}
