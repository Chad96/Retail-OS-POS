import { describe, expect, it, vi } from 'vitest';
import { cx, h, replaceChildren, uniqueId } from './h.js';

describe('h()', () => {
  it('renders untrusted strings as text, never as markup', () => {
    const el = h('div', null, '<img src=x onerror=alert(1)>');
    expect(el.childElementCount).toBe(0);
    expect(el.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('sets attributes, booleans, dataset and styles', () => {
    const el = h('input', {
      id: 'qty',
      disabled: true,
      hidden: false,
      placeholder: undefined,
      dataset: { sku: 'ABC-1', ignored: null },
      style: { width: '10px', '--accent': 'red' },
    });
    expect(el.id).toBe('qty');
    expect(el.hasAttribute('disabled')).toBe(true);
    expect(el.hasAttribute('hidden')).toBe(false);
    expect(el.hasAttribute('placeholder')).toBe(false);
    expect(el.dataset.sku).toBe('ABC-1');
    expect('ignored' in el.dataset).toBe(false);
    expect(el.style.width).toBe('10px');
    expect(el.style.getPropertyValue('--accent')).toBe('red');
  });

  it('attaches event listeners from on* props', () => {
    const onClick = vi.fn();
    const button = h('button', { onClick }, 'Go');
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(button.hasAttribute('onclick')).toBe(false);
  });

  it('flattens nested children and skips empty values', () => {
    const el = h('ul', null, [h('li', null, 'a'), [null, false, h('li', null, 'b')]], undefined, 0);
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.textContent).toBe('ab0');
  });

  it('replaceChildren swaps content', () => {
    const el = h('div', null, 'old');
    replaceChildren(el, h('span', null, 'new'));
    expect(el.innerHTML).toBe('<span>new</span>');
  });
});

describe('cx()', () => {
  it('combines strings, arrays and conditional objects', () => {
    expect(
      cx('btn', ['btn--primary', null], { 'is-active': true, 'is-hidden': false }, false),
    ).toBe('btn btn--primary is-active');
  });
});

describe('uniqueId()', () => {
  it('never repeats', () => {
    expect(uniqueId('x')).not.toBe(uniqueId('x'));
  });
});
