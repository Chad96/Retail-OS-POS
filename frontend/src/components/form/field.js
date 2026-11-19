import { h, uniqueId } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './form.css';

/**
 * Wraps a form control with its label, hint and error message, wiring the
 * ARIA relationships (`for`, `aria-describedby`, `aria-invalid`) so screen
 * readers announce all three. Used by createInput and createSelect; can wrap
 * any custom control too.
 *
 * @param {{
 *   control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
 *   label: string,
 *   hideLabel?: boolean,
 *   hint?: string,
 *   error?: string,
 *   required?: boolean,
 *   className?: string,
 *   controlWrapper?: HTMLElement,
 * }} options
 */
export function createField(options) {
  const { control } = options;
  if (!control.id) control.id = uniqueId('field');
  const hintId = `${control.id}-hint`;
  const errorId = `${control.id}-error`;

  const hintEl = h('p', { class: 'field__hint', id: hintId }, options.hint ?? '');
  const errorEl = h(
    'p',
    { class: 'field__error', id: errorId },
    icon('circle-alert', { size: 14 }),
    h('span', null),
  );

  const root = h(
    'div',
    { class: ['field', options.className] },
    h(
      'label',
      { class: ['field__label', { 'sr-only': options.hideLabel }], for: control.id },
      options.label,
      options.required ? h('span', { class: 'field__required', 'aria-hidden': 'true' }, '*') : null,
    ),
    options.controlWrapper ?? control,
    hintEl,
    errorEl,
  );

  if (options.required) control.required = true;

  /** @param {string | null | undefined} message */
  const setError = (message) => {
    const hasError = Boolean(message);
    root.classList.toggle('field--invalid', hasError);
    errorEl.hidden = !hasError;
    /** @type {HTMLElement} */ (errorEl.lastElementChild).textContent = message ?? '';
    if (hasError) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    syncDescribedBy();
  };

  /** @param {string | null | undefined} hint */
  const setHint = (hint) => {
    hintEl.textContent = hint ?? '';
    hintEl.hidden = !hint;
    syncDescribedBy();
  };

  const syncDescribedBy = () => {
    const ids = [];
    if (!hintEl.hidden) ids.push(hintId);
    if (!errorEl.hidden) ids.push(errorId);
    if (ids.length) control.setAttribute('aria-describedby', ids.join(' '));
    else control.removeAttribute('aria-describedby');
  };

  setHint(options.hint);
  setError(options.error);

  return { el: root, control, setError, setHint };
}
