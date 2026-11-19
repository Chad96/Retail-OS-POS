import { h } from '../../core/dom/h.js';
import './feedback.css';

/**
 * Placeholder shape shown while content loads. Skeletons are decorative
 * (aria-hidden); the region they sit in should carry `aria-busy="true"` and
 * a text alternative (see createLoadingRegion).
 *
 * @param {{ width?: string, height?: string, variant?: 'text' | 'rect' | 'circle', className?: string }} [options]
 */
export function createSkeleton(options = {}) {
  return h('span', {
    class: ['skeleton', `skeleton--${options.variant ?? 'text'}`, options.className],
    'aria-hidden': 'true',
    style: { width: options.width, height: options.height },
  });
}

/**
 * A block of text-line skeletons with an accessible "Loading…" announcement.
 *
 * @param {{ lines?: number, label?: string }} [options]
 */
export function createLoadingRegion(options = {}) {
  const lines = options.lines ?? 3;
  return h(
    'div',
    { class: 'loading-region', 'aria-busy': 'true' },
    h('span', { class: 'sr-only', role: 'status' }, options.label ?? 'Loading…'),
    Array.from({ length: lines }, (_, index) =>
      createSkeleton({ width: index === lines - 1 ? '60%' : '100%' }),
    ),
  );
}
