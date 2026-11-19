import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import { createSpinner } from '../spinner/spinner.js';
import './button.css';

/**
 * @typedef {'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle'} ButtonVariant
 * @typedef {'sm' | 'md' | 'lg' | 'xl'} ButtonSize
 *
 * @typedef {{
 *   label: string,
 *   variant?: ButtonVariant,
 *   size?: ButtonSize,
 *   icon?: import('../icon/icon.js').IconName,
 *   iconEnd?: import('../icon/icon.js').IconName,
 *   iconOnly?: boolean,
 *   type?: 'button' | 'submit' | 'reset',
 *   disabled?: boolean,
 *   loading?: boolean,
 *   block?: boolean,
 *   href?: string,
 *   onClick?: (event: MouseEvent) => void,
 *   className?: string,
 *   attrs?: Record<string, unknown>,
 * }} ButtonOptions
 */

const ICON_SIZES = { sm: 15, md: 16, lg: 18, xl: 20 };

/**
 * Creates a button (or a button-styled link when `href` is given).
 *
 * For icon-only buttons the `label` becomes the accessible name, so it is
 * always required.
 *
 * @param {ButtonOptions} options
 * @returns {HTMLButtonElement | HTMLAnchorElement}
 */
export function createButton(options) {
  if (!options.label)
    throw new Error('createButton requires a label (used as the accessible name).');

  const variant = options.variant ?? 'secondary';
  const size = options.size ?? 'md';
  const iconSize = ICON_SIZES[size];
  const tag = options.href ? 'a' : 'button';

  const el = /** @type {HTMLButtonElement | HTMLAnchorElement} */ (
    h(
      tag,
      {
        ...options.attrs,
        class: [
          'btn',
          `btn--${variant}`,
          `btn--${size}`,
          { 'btn--icon-only': options.iconOnly, 'btn--block': options.block },
          options.className,
        ],
        type: tag === 'button' ? (options.type ?? 'button') : undefined,
        href: options.href,
        'aria-label': options.iconOnly ? options.label : undefined,
        title: options.iconOnly ? options.label : undefined,
        onClick: options.onClick,
      },
      options.icon
        ? h('span', { class: 'btn__icon' }, icon(options.icon, { size: iconSize }))
        : null,
      options.iconOnly ? null : h('span', { class: 'btn__label' }, options.label),
      options.iconEnd
        ? h('span', { class: 'btn__icon' }, icon(options.iconEnd, { size: iconSize }))
        : null,
    )
  );

  if (options.disabled) setButtonDisabled(el, true);
  if (options.loading) setButtonLoading(el, true);
  return el;
}

/**
 * @param {HTMLButtonElement | HTMLAnchorElement} button
 * @param {boolean} disabled
 */
export function setButtonDisabled(button, disabled) {
  if (button instanceof HTMLButtonElement) {
    button.disabled = disabled;
  } else if (disabled) {
    button.setAttribute('aria-disabled', 'true');
    button.tabIndex = -1;
  } else {
    button.removeAttribute('aria-disabled');
    button.removeAttribute('tabindex');
  }
}

/**
 * Puts a button into (or out of) its loading state: shows a spinner, marks
 * it busy and disables it so a double-click cannot submit twice. The label
 * stays in place so the button keeps its width.
 *
 * @param {HTMLButtonElement | HTMLAnchorElement} button
 * @param {boolean} loading
 */
export function setButtonLoading(button, loading) {
  const existing = button.querySelector(':scope > .btn__spinner');
  if (loading) {
    if (!existing) {
      button.prepend(h('span', { class: 'btn__spinner' }, createSpinner({ size: 16 })));
    }
    button.classList.add('is-loading');
    button.setAttribute('aria-busy', 'true');
    button.dataset.wasDisabled = String(button.matches(':disabled, [aria-disabled="true"]'));
    setButtonDisabled(button, true);
  } else {
    existing?.remove();
    button.classList.remove('is-loading');
    button.removeAttribute('aria-busy');
    if (button.dataset.wasDisabled !== 'true') setButtonDisabled(button, false);
    delete button.dataset.wasDisabled;
  }
}
