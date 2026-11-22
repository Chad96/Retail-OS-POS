import { describe, expect, it } from 'vitest';
import { centsToDecimal, parseMoneyText } from './parse.js';

const cents = (text: string) => {
  const result = parseMoneyText(text);
  expect(result.ok, `${text} -> ${JSON.stringify(result)}`).toBe(true);
  return result.ok ? result.cents : NaN;
};
const refused = (text: string) => {
  const result = parseMoneyText(text);
  expect(result.ok, `${text} should be refused`).toBe(false);
  return result.ok ? '' : result.message;
};

describe('parseMoneyText()', () => {
  it.each([
    ['49.99', 4999],
    ['49,99', 4999],
    ['R 49.99', 4999],
    ['R49,99', 4999],
    ['ZAR 12', 1200],
    ['12', 1200],
    ['0.5', 50],
    ['.5', 50],
    ['1 234.50', 123450],
    ['1,234.50', 123450],
    ['1.234,50', 123450],
    ['1.234.567', 123456700],
    ['12500', 1250000],
    ['0', 0],
    ['99999999.99', 9999999999],
  ])('reads %s as %s cents', (text, expected) => {
    expect(cents(text)).toBe(expected);
  });

  it('refuses ambiguous amounts rather than guessing', () => {
    for (const text of ['12,500', '1.234', '12.500', '1,2345', '1.2.3', '1,234,56']) {
      expect(refused(text)).toMatch(/unclear|two digits/);
    }
  });

  it('refuses empty, non-numeric, negative and oversized amounts', () => {
    expect(refused('')).toContain('Enter an amount');
    expect(refused('abc')).toContain('numbers only');
    expect(refused('-5')).toContain('numbers only');
    expect(refused('12.345')).toMatch(/unclear/);
    expect(refused('12.3456')).toContain('two digits');
    expect(refused('100000000')).toContain('too large');
  });

  it('formats cents as plain decimal text', () => {
    expect(centsToDecimal(4999)).toBe('49.99');
    expect(centsToDecimal(5)).toBe('0.05');
    expect(centsToDecimal(1200)).toBe('12.00');
    expect(cents(centsToDecimal(123456))).toBe(123456);
  });
});
