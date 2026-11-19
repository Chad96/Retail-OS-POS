import { describe, expect, it } from 'vitest';
import { createInput } from './input.js';
import { createSelect } from './select.js';

describe('form fields', () => {
  it('associates the label and hint with the input', () => {
    const field = createInput({ label: 'SKU', hint: 'Letters and numbers' });
    const label = field.el.querySelector('label');
    expect(label?.htmlFor).toBe(field.input.id);
    const describedBy = field.input.getAttribute('aria-describedby');
    expect(field.el.querySelector(`#${describedBy}`)?.textContent).toBe('Letters and numbers');
  });

  it('announces errors via aria-invalid and aria-describedby, and clears them', () => {
    const field = createInput({ label: 'Email', hint: 'Work email' });
    field.setError('Enter a valid email address.');
    expect(field.input.getAttribute('aria-invalid')).toBe('true');
    const ids = field.input.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids).toHaveLength(2);
    expect(field.el.querySelector(`#${ids[1]}`)?.textContent).toBe('Enter a valid email address.');

    field.setError(null);
    expect(field.input.hasAttribute('aria-invalid')).toBe(false);
    expect(field.input.getAttribute('aria-describedby')).toBe(ids[0]);
  });

  it('marks required fields', () => {
    const field = createInput({ label: 'Name', required: true });
    expect(field.input.required).toBe(true);
    expect(field.el.querySelector('.field__required')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('select renders options and a non-selectable placeholder', () => {
    const field = createSelect({
      label: 'Role',
      placeholder: 'Choose a role',
      options: [
        { value: 'cashier', label: 'Cashier' },
        { value: 'manager', label: 'Manager' },
      ],
    });
    expect(field.getValue()).toBe('');
    expect(field.select.options[0].disabled).toBe(true);
    field.setValue('manager');
    expect(field.getValue()).toBe('manager');
  });
});
