import { describe, expect, it } from 'vitest';
import { formatQuantity, parseQuantity, quantityForInput } from './quantity.js';

const ok = (text) => {
  const result = parseQuantity(text);
  expect(result.ok, `${text} -> ${JSON.stringify(result)}`).toBe(true);
  return result.quantity;
};
const refused = (text) => {
  const result = parseQuantity(text);
  expect(result.ok, `${text} should be refused`).toBe(false);
  return result.message;
};

describe('parseQuantity()', () => {
  it.each([
    ['12', 12],
    ['0', 0],
    ['2.5', 2.5],
    ['2,5', 2.5],
    ['0.125', 0.125],
    ['1 500', 1500],
    ['1500', 1500],
    ['  7  ', 7],
    ['2.50', 2.5],
    ['10.25', 10.25],
  ])('reads %s as %s', (text, expected) => {
    expect(ok(text)).toBe(expected);
  });

  it('refuses empty and non-numeric input', () => {
    expect(refused('')).toContain('Enter a quantity');
    expect(refused('   ')).toContain('Enter a quantity');
    for (const text of ['abc', '-3', '+3', '1e3', '2..5', '2.5.1', '.5', '5.', '1/2', '1,5,5']) {
      expect(refused(text)).toContain('numbers only');
    }
  });

  it('refuses a separator followed by exactly three digits instead of guessing', () => {
    for (const text of ['1,500', '1.500', '12,345', '2.250']) {
      expect(refused(text)).toContain('two ways');
    }
  });

  it('refuses more than three decimals and huge numbers', () => {
    expect(refused('1.2345')).toContain('at most 3 decimals');
    expect(refused('1000000000')).toContain('too large');
    expect(ok('999999999')).toBe(999999999);
  });
});

describe('formatting', () => {
  it('shows whole numbers plainly and trims decimals', () => {
    expect(formatQuantity(12)).toBe('12');
    expect(formatQuantity(2.5)).toMatch(/^2[,.]5$/);
    expect(formatQuantity(0.125)).toMatch(/^0[,.]125$/);
  });

  it('round-trips through the input field', () => {
    for (const value of [0, 1, 2.5, 0.125, 1234.5]) {
      expect(ok(quantityForInput(value))).toBe(value);
    }
  });
});
