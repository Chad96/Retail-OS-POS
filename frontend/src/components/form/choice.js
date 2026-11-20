import { h, uniqueId } from '../../core/dom/h.js';
import './choice.css';

/**
 * Native checkbox with a visible label and optional description. Uses the real
 * <input type="checkbox">, so keyboard, focus and screen-reader behaviour are
 * the platform's own.
 *
 * @param {{
 *   label: string,
 *   description?: string,
 *   name?: string,
 *   value?: string,
 *   checked?: boolean,
 *   disabled?: boolean,
 *   onChange?: (checked: boolean) => void,
 * }} options
 */
export function createCheckbox(options) {
  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'checkbox',
      class: 'choice__input',
      name: options.name,
      value: options.value,
      checked: options.checked,
      disabled: options.disabled,
    })
  );
  if (options.onChange) input.addEventListener('change', () => options.onChange?.(input.checked));
  return { el: choiceLabel(input, options), input };
}

/**
 * A group of mutually exclusive options, wrapped in a labelled <fieldset>.
 *
 * @param {{
 *   legend: string,
 *   name?: string,
 *   options: Array<{ value: string, label: string, description?: string, disabled?: boolean }>,
 *   value?: string,
 *   hideLegend?: boolean,
 *   onChange?: (value: string) => void,
 * }} options
 */
export function createRadioGroup(options) {
  const name = options.name ?? uniqueId('radio');
  /** @type {HTMLInputElement[]} */
  const inputs = [];

  const labels = options.options.map((option) => {
    const input = /** @type {HTMLInputElement} */ (
      h('input', {
        type: 'radio',
        class: 'choice__input',
        name,
        value: option.value,
        checked: option.value === options.value,
        disabled: option.disabled,
      })
    );
    input.addEventListener('change', () => {
      if (input.checked) options.onChange?.(input.value);
    });
    inputs.push(input);
    return choiceLabel(input, option);
  });

  const el = h(
    'fieldset',
    { class: 'choice-group' },
    h(
      'legend',
      { class: ['choice-group__legend', { 'sr-only': options.hideLegend }] },
      options.legend,
    ),
    labels,
  );

  return {
    el,
    getValue: () => inputs.find((input) => input.checked)?.value ?? '',
    /** @param {string} value */
    setValue: (value) => {
      for (const input of inputs) input.checked = input.value === value;
    },
  };
}

/**
 * @param {HTMLInputElement} input
 * @param {{ label: string, description?: string, disabled?: boolean }} options
 */
function choiceLabel(input, options) {
  return h(
    'label',
    { class: ['choice', { 'is-disabled': options.disabled }] },
    input,
    h('span', { class: 'choice__mark', 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'choice__text' },
      h('span', { class: 'choice__label' }, options.label),
      options.description ? h('span', { class: 'choice__description' }, options.description) : null,
    ),
  );
}
