import { h } from '../../core/dom/h.js';
import { createField } from './field.js';

/**
 * Multi-line text field with label, hint and error (same wiring as inputs).
 *
 * @param {{
 *   label: string,
 *   value?: string,
 *   rows?: number,
 *   maxLength?: number,
 *   hint?: string,
 *   error?: string,
 *   placeholder?: string,
 *   disabled?: boolean,
 *   hideLabel?: boolean,
 * }} options
 */
export function createTextarea(options) {
  const textarea = /** @type {HTMLTextAreaElement} */ (
    h('textarea', {
      class: 'textarea__control',
      rows: String(options.rows ?? 3),
      maxlength: options.maxLength ? String(options.maxLength) : undefined,
      placeholder: options.placeholder,
      disabled: options.disabled,
    })
  );
  if (options.value !== undefined) textarea.value = options.value;

  const field = createField({ ...options, control: textarea });
  return {
    ...field,
    textarea,
    getValue: () => textarea.value,
    /** @param {string} value */
    setValue: (value) => {
      textarea.value = value;
    },
    focus: () => textarea.focus(),
  };
}
