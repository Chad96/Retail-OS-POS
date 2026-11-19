import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './toast.css';

/**
 * @typedef {'info' | 'success' | 'warning' | 'danger'} ToastTone
 * @typedef {{
 *   title: string,
 *   message?: string,
 *   tone?: ToastTone,
 *   duration?: number,
 *   action?: { label: string, onClick: () => void },
 *   dismissible?: boolean,
 * }} ToastOptions
 */

const TONE_ICONS = {
  info: 'info',
  success: 'circle-check',
  warning: 'triangle-alert',
  danger: 'circle-x',
};

const DEFAULT_DURATION_MS = 5000;
const MAX_VISIBLE = 4;

/**
 * Creates a toast stack. Most code should use the shared `toast` instance
 * below; `createToaster` exists for tests and isolated containers.
 *
 * Accessibility: each toast is its own live region — `role="status"`
 * (polite) normally, `role="alert"` (assertive) for danger. Timers pause
 * while the pointer is over a toast or focus is inside it, so nobody loses a
 * message they are reading. `duration: 0` keeps a toast until dismissed
 * (used for "update available").
 *
 * @param {{ parent?: HTMLElement }} [options]
 */
export function createToaster(options = {}) {
  /** @type {HTMLElement | null} */
  let region = null;

  const ensureRegion = () => {
    if (region?.isConnected) return region;
    region = h('section', { class: 'toaster', 'aria-label': 'Notifications' });
    (options.parent ?? document.body).append(region);
    return region;
  };

  /** @param {ToastOptions} toastOptions */
  const show = (toastOptions) => {
    const tone = toastOptions.tone ?? 'info';
    const duration = toastOptions.duration ?? DEFAULT_DURATION_MS;
    const container = ensureRegion();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let remaining = duration;
    let startedAt = 0;

    const dismiss = () => {
      clearTimeout(timer);
      if (!el.isConnected) return;
      el.classList.add('is-leaving');
      const removeNow = () => el.remove();
      el.addEventListener('animationend', removeNow, { once: true });
      // Fallback for reduced motion / environments without animations.
      setTimeout(removeNow, 250);
    };

    let running = false;
    const startTimer = () => {
      if (duration <= 0 || running) return;
      running = true;
      startedAt = Date.now();
      timer = setTimeout(dismiss, Math.max(remaining, 0));
    };
    const pauseTimer = () => {
      if (!running) return;
      running = false;
      clearTimeout(timer);
      remaining -= Date.now() - startedAt;
    };

    const el = h(
      'div',
      {
        class: ['toast', `toast--${tone}`],
        role: tone === 'danger' ? 'alert' : 'status',
        onMouseenter: pauseTimer,
        onMouseleave: startTimer,
        onFocusin: pauseTimer,
        onFocusout: startTimer,
      },
      h(
        'span',
        { class: 'toast__icon' },
        icon(/** @type {any} */ (TONE_ICONS[tone]), { size: 18 }),
      ),
      h(
        'div',
        { class: 'toast__content' },
        h('p', { class: 'toast__title' }, toastOptions.title),
        toastOptions.message ? h('p', { class: 'toast__message' }, toastOptions.message) : null,
        toastOptions.action
          ? h(
              'button',
              {
                type: 'button',
                class: 'toast__action',
                onClick: () => {
                  toastOptions.action?.onClick();
                  dismiss();
                },
              },
              toastOptions.action.label,
            )
          : null,
      ),
      toastOptions.dismissible === false
        ? null
        : h(
            'button',
            {
              type: 'button',
              class: 'toast__close',
              'aria-label': 'Dismiss notification',
              onClick: dismiss,
            },
            icon('x', { size: 16 }),
          ),
    );

    container.append(el);
    const visible = [...container.querySelectorAll('.toast:not(.is-leaving)')];
    if (visible.length > MAX_VISIBLE) visible[0].remove();
    startTimer();

    return { el, dismiss };
  };

  return {
    show,
    /** @param {string} title @param {Omit<ToastOptions, 'title' | 'tone'>} [rest] */
    info: (title, rest) => show({ ...rest, title, tone: 'info' }),
    /** @param {string} title @param {Omit<ToastOptions, 'title' | 'tone'>} [rest] */
    success: (title, rest) => show({ ...rest, title, tone: 'success' }),
    /** @param {string} title @param {Omit<ToastOptions, 'title' | 'tone'>} [rest] */
    warning: (title, rest) => show({ ...rest, title, tone: 'warning' }),
    /** @param {string} title @param {Omit<ToastOptions, 'title' | 'tone'>} [rest] */
    error: (title, rest) => show({ ...rest, title, tone: 'danger' }),
    clear: () => region?.replaceChildren(),
  };
}

/** Shared application toaster. */
export const toast = createToaster();
