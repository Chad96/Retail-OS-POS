import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './badge.css';

/**
 * @typedef {'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info'} Tone
 */

/**
 * Compact status label. Never rely on colour alone: the label text carries
 * the meaning, the tone reinforces it.
 *
 * @param {{
 *   label: string,
 *   tone?: Tone,
 *   dot?: boolean,
 *   icon?: import('../icon/icon.js').IconName,
 *   className?: string,
 * }} options
 */
export function createBadge(options) {
  return h(
    'span',
    { class: ['badge', `badge--${options.tone ?? 'neutral'}`, options.className] },
    options.dot ? h('span', { class: 'badge__dot', 'aria-hidden': 'true' }) : null,
    options.icon ? icon(options.icon, { size: 12, strokeWidth: 2 }) : null,
    h('span', { class: 'badge__label' }, options.label),
  );
}

/**
 * Updates an existing badge in place (used for live status indicators).
 *
 * @param {HTMLElement} badge
 * @param {{ label: string, tone?: Tone }} options
 */
export function updateBadge(badge, options) {
  badge.className = badge.className.replace(/badge--\w+/, `badge--${options.tone ?? 'neutral'}`);
  const label = badge.querySelector('.badge__label');
  if (label) label.textContent = options.label;
}
