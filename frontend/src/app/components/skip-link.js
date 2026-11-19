import { h } from '../../core/dom/h.js';

/**
 * "Skip to content" link for keyboard users. Browsers do not reliably move
 * focus when following an in-page #fragment, so focus is moved explicitly.
 *
 * @param {HTMLElement} target must have an id and tabindex="-1"
 * @param {string} [label]
 */
export function createSkipLink(target, label = 'Skip to content') {
  return h(
    'a',
    {
      class: 'skip-link',
      href: `#${target.id}`,
      onClick: (/** @type {MouseEvent} */ event) => {
        event.preventDefault();
        target.focus();
      },
    },
    label,
  );
}
