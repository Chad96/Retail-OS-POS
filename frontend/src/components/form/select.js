import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import { createField } from './field.js';

/**
 * Styled native <select>. Native selects are deliberately used over a custom
 * listbox: they are fully keyboard/screen-reader accessible and give the
 * best picker experience on touch tills and tablets.
 *
 * @param {{
 *   label: string,
 *   name?: string,
 *   options: Array<{ value: string, label: string, disabled?: boolean }>,
 *   value?: string,
 *   placeholder?: string,
 *   hint?: string,
 *   error?: string,
 *   required?: boolean,
 *   disabled?: boolean,
 *   hideLabel?: boolean,
 *   onChange?: (value: string, event: Event) => void,
 * }} options
 */
export function createSelect(options) {
  const select = /** @type {HTMLSelectElement} */ (
    h(
      'select',
      { class: 'select__control', name: options.name, disabled: options.disabled },
      options.placeholder
        ? h(
            'option',
            { value: '', disabled: true, selected: options.value === undefined },
            options.placeholder,
          )
        : null,
      options.options.map((option) =>
        h('option', { value: option.value, disabled: option.disabled }, option.label),
      ),
    )
  );
  if (options.value !== undefined) select.value = options.value;
  if (options.onChange)
    select.addEventListener('change', (e) => options.onChange?.(select.value, e));

  const wrapper = h(
    'div',
    { class: ['select', { 'is-disabled': options.disabled }] },
    select,
    h('span', { class: 'select__chevron' }, icon('chevrons-up-down', { size: 14 })),
  );

  const field = createField({ ...options, control: select, controlWrapper: wrapper });

  return {
    ...field,
    select,
    getValue: () => select.value,
    /** @param {string} value */
    setValue: (value) => {
      select.value = value;
    },
  };
}
