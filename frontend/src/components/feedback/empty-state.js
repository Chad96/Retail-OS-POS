import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import { createButton } from '../button/button.js';
import './feedback.css';

/**
 * Explains why a region has no content and, where possible, what to do next.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   icon?: import('../icon/icon.js').IconName,
 *   tone?: 'default' | 'danger',
 *   actions?: import('../../core/dom/h.js').Child,
 *   compact?: boolean,
 *   className?: string,
 *   headingLevel?: 'h1' | 'h2' | 'h3' | 'p',
 * }} options
 */
export function createEmptyState(options) {
  return h(
    'div',
    {
      class: [
        'empty-state',
        `empty-state--${options.tone ?? 'default'}`,
        { 'empty-state--compact': options.compact },
        options.className,
      ],
    },
    options.icon
      ? h(
          'div',
          { class: 'empty-state__icon' },
          icon(options.icon, { size: options.compact ? 20 : 24 }),
        )
      : null,
    h(options.headingLevel ?? 'h3', { class: 'empty-state__title' }, options.title),
    options.description ? h('p', { class: 'empty-state__description' }, options.description) : null,
    options.actions ? h('div', { class: 'empty-state__actions' }, options.actions) : null,
  );
}

/**
 * Error variant with an optional retry action. Announced to assistive
 * technology via role="alert".
 *
 * @param {{
 *   title?: string,
 *   description?: string,
 *   onRetry?: () => void,
 *   retryLabel?: string,
 *   compact?: boolean,
 * }} [options]
 */
export function createErrorState(options = {}) {
  const el = createEmptyState({
    title: options.title ?? 'Something went wrong',
    description:
      options.description ?? 'Please try again. If the problem continues, contact support.',
    icon: 'triangle-alert',
    tone: 'danger',
    compact: options.compact,
    actions: options.onRetry
      ? createButton({
          label: options.retryLabel ?? 'Try again',
          icon: 'refresh-cw',
          size: 'sm',
          onClick: options.onRetry,
        })
      : null,
  });
  el.setAttribute('role', 'alert');
  return el;
}
