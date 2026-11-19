import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './spinner.css';

/**
 * Indeterminate loading indicator. With a `label` it announces itself as a
 * status; without one it is decorative (use inside an element that already
 * communicates `aria-busy`).
 *
 * @param {{ size?: number, label?: string, className?: string }} [options]
 */
export function createSpinner(options = {}) {
  const spinner = h(
    'span',
    {
      class: ['spinner', options.className],
      role: options.label ? 'status' : undefined,
      'aria-hidden': options.label ? undefined : 'true',
    },
    icon('loader-circle', { size: options.size ?? 16 }),
    options.label ? h('span', { class: 'sr-only' }, options.label) : null,
  );
  return spinner;
}
