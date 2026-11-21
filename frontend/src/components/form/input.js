import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import { createField } from './field.js';

/**
 * Text-like input with label, optional leading icon, hint and error.
 *
 * @param {{
 *   label: string,
 *   name?: string,
 *   type?: 'text' | 'email' | 'password' | 'search' | 'tel' | 'number' | 'url',
 *   value?: string,
 *   placeholder?: string,
 *   hint?: string,
 *   error?: string,
 *   required?: boolean,
 *   disabled?: boolean,
 *   readOnly?: boolean,
 *   hideLabel?: boolean,
 *   icon?: import('../icon/icon.js').IconName,
 *   prefix?: string,
 *   size?: 'md' | 'lg',
 *   autocomplete?: string,
 *   inputMode?: string,
 *   onInput?: (value: string, event: Event) => void,
 *   onChange?: (value: string, event: Event) => void,
 *   attrs?: Record<string, unknown>,
 * }} options
 */
export function createInput(options) {
  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      ...options.attrs,
      class: 'input__control',
      type: options.type ?? 'text',
      name: options.name,
      placeholder: options.placeholder,
      autocomplete: options.autocomplete,
      inputmode: options.inputMode,
      disabled: options.disabled,
      readonly: options.readOnly,
    })
  );
  if (options.value !== undefined) input.value = options.value;

  if (options.onInput) input.addEventListener('input', (e) => options.onInput?.(input.value, e));
  if (options.onChange) input.addEventListener('change', (e) => options.onChange?.(input.value, e));

  const wrapper = h(
    'div',
    {
      class: [
        'input',
        `input--${options.size ?? 'md'}`,
        {
          'input--with-icon': options.icon,
          'input--with-prefix': options.prefix,
          'is-disabled': options.disabled,
        },
      ],
    },
    options.icon ? h('span', { class: 'input__icon' }, icon(options.icon, { size: 16 })) : null,
    options.prefix
      ? h('span', { class: 'input__prefix', 'aria-hidden': 'true' }, options.prefix)
      : null,
    input,
  );

  const field = createField({ ...options, control: input, controlWrapper: wrapper });

  return {
    ...field,
    input,
    getValue: () => input.value,
    /** @param {string} value */
    setValue: (value) => {
      input.value = value;
    },
    /** @param {boolean} disabled */
    setDisabled: (disabled) => {
      input.disabled = disabled;
      wrapper.classList.toggle('is-disabled', disabled);
    },
    focus: () => input.focus(),
  };
}
