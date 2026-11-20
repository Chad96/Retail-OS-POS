import { describe, expect, it, vi } from 'vitest';
import { createAlert } from '../feedback/alert.js';
import { createCheckbox, createRadioGroup } from './choice.js';

describe('createCheckbox()', () => {
  it('is a real checkbox with a visible label and reports changes', () => {
    const onChange = vi.fn();
    const { el, input } = createCheckbox({
      label: 'Branch is active',
      description: 'Can be used',
      checked: true,
      onChange,
    });
    expect(input.type).toBe('checkbox');
    expect(input.checked).toBe(true);
    expect(el.tagName).toBe('LABEL');
    expect(el.textContent).toContain('Branch is active');
    expect(el.textContent).toContain('Can be used');

    input.checked = false;
    input.dispatchEvent(new Event('change'));
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

describe('createRadioGroup()', () => {
  const options = [
    { value: 'all', label: 'All branches' },
    { value: 'selected', label: 'Selected only', disabled: true },
  ];

  it('is a labelled fieldset of mutually exclusive native radios', () => {
    const group = createRadioGroup({ legend: 'Branch access', options, value: 'all' });
    expect(group.el.tagName).toBe('FIELDSET');
    expect(group.el.querySelector('legend')?.textContent).toBe('Branch access');
    const radios = [...group.el.querySelectorAll('input')];
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(radios[1]?.disabled).toBe(true);
    expect(group.getValue()).toBe('all');
  });

  it('reports the selected value and can be set programmatically', () => {
    const onChange = vi.fn();
    const group = createRadioGroup({
      legend: 'Mode',
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ],
      value: 'a',
      onChange,
    });
    const [, second] = [...group.el.querySelectorAll('input')];
    if (second) {
      second.checked = true;
      second.dispatchEvent(new Event('change'));
    }
    expect(onChange).toHaveBeenCalledWith('b');
    expect(group.getValue()).toBe('b');
    group.setValue('a');
    expect(group.getValue()).toBe('a');
  });
});

describe('createAlert()', () => {
  it('announces errors assertively and other tones politely', () => {
    expect(createAlert({ tone: 'danger', message: 'Nope' }).getAttribute('role')).toBe('alert');
    expect(createAlert({ tone: 'success', message: 'Done' }).getAttribute('role')).toBe('status');
    expect(createAlert({ message: 'FYI' }).getAttribute('role')).toBe('status');
  });

  it('shows text safely, never as markup', () => {
    const alert = createAlert({ title: 'T', message: '<img src=x onerror=alert(1)>' });
    expect(alert.querySelector('img')).toBeNull();
    expect(alert.textContent).toContain('<img src=x');
  });
});
