import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './alert.css';

const TONE_ICONS = /** @type {const} */ ({
  info: 'info',
  success: 'circle-check',
  warning: 'triangle-alert',
  danger: 'circle-alert',
});

/**
 * Inline message for the result of an action (form error, success note).
 * Danger alerts use role="alert" (announced immediately); others use a polite
 * status. For page- or form-level messages; use toasts for transient ones.
 *
 * @param {{
 *   tone?: 'info' | 'success' | 'warning' | 'danger',
 *   title?: string,
 *   message: string,
 *   className?: string,
 * }} options
 */
export function createAlert(options) {
  const tone = options.tone ?? 'info';
  return h(
    'div',
    {
      class: ['alert', `alert--${tone}`, options.className],
      role: tone === 'danger' ? 'alert' : 'status',
    },
    h('span', { class: 'alert__icon' }, icon(TONE_ICONS[tone], { size: 18 })),
    h(
      'div',
      { class: 'alert__body' },
      options.title ? h('p', { class: 'alert__title' }, options.title) : null,
      h('p', { class: 'alert__message' }, options.message),
    ),
  );
}
