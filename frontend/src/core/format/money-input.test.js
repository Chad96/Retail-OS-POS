import { describe, expect, it } from 'vitest';
import { MAX_CENTS, formatCentsForInput, parseMoney } from './money-input.js';

// Built from character codes so this file stays pure ASCII.
const NBSP = String.fromCharCode(0xa0); // the space Intl uses between digit groups
const POUND = String.fromCharCode(0xa3);

const cents = (text) => {
  const result = parseMoney(text);
  return result.ok ? result.cents : `ERROR: ${result.message}`;
};

describe('parseMoney() - clear amounts', () => {
  it.each([
    ['49.99', 4999],
    ['49,99', 4999], // South African comma decimal
    ['R 49.99', 4999],
    ['R49,99', 4999],
    ['r49.99', 4999],
    ['ZAR 49.99', 4999],
    ['  49.99  ', 4999],
    ['12', 1200],
    ['0', 0],
    ['0.5', 50],
    ['0,05', 5],
    ['.5', 50],
    [',75', 75],
    ['12.5', 1250],
    ['12.50', 1250],
    ['1 234.50', 123_450], // space as thousands separator
    [`1${NBSP}234,50`, 123_450], // non-breaking space (what Intl produces)
    ['1,234.50', 123_450],
    ['1.234,50', 123_450],
    ['1,234,567.89', 123_456_789],
    ['1.234.567,89', 123_456_789],
    ['12.345,67', 1_234_567], // European grouping: R12 345,67
    ['1,234,567', 123_456_700], // repeated separator is unambiguous thousands
    ['100000', 10_000_000],
    ['12.', 1200],
  ])('reads %j as %i cents', (text, expected) => {
    expect(cents(text)).toBe(expected);
  });

  it('is exact: never produces floating point drift', () => {
    // 19.99 * 100 === 1998.9999999999998 in floating point.
    expect(cents('19.99')).toBe(1999);
    expect(cents('0.07')).toBe(7);
    expect(cents('1.15')).toBe(115);
    expect(cents('4.35')).toBe(435);
    expect(cents('8.2')).toBe(820);
  });

  it('accepts the largest allowed amount and nothing beyond it', () => {
    expect(cents('99999999.99')).toBe(MAX_CENTS);
    expect(cents('100000000.00')).toMatch(/ERROR: That amount is too large/);
    expect(cents('99999999999999999999')).toMatch(/ERROR: That amount is too large/);
  });
});

describe('parseMoney() - refuses to guess', () => {
  it.each(['1.234', '12,500', '0.123', '999,999'])(
    'refuses %j: it could be thousands or decimals',
    (text) => {
      expect(cents(text)).toMatch(/ERROR: That amount is unclear/);
    },
  );

  it.each(['1.5.5', '1,2,3', '1,23,456', '1.234,5,6'])(
    'refuses the malformed grouping %j',
    (text) => {
      expect(cents(text)).toMatch(/^ERROR/);
    },
  );

  it.each(['49.999', '1.5000', '3,141'])('refuses more than two decimals: %j', (text) => {
    expect(cents(text)).toMatch(/^ERROR/);
  });

  it.each([
    '',
    '   ',
    'R',
    'R ',
    ',',
    '.',
    'abc',
    '12abc',
    '1e3',
    '-5',
    '+5',
    '4 9.99x',
    '49.99%',
    `${POUND}49.99`,
    '(5)',
  ])('refuses %j', (text) => {
    expect(cents(text)).toMatch(/^ERROR/);
  });

  it('explains what to do in plain language', () => {
    expect(cents('')).toMatch(/Enter an amount/);
    expect(cents('abc')).toMatch(/numbers only/);
    expect(cents('12,500')).toMatch(/Write R12 500 as 12500/);
    expect(cents('49.999')).toMatch(/two digits for the cents/);
  });
});

describe('formatCentsForInput()', () => {
  it.each([
    [0, '0.00'],
    [5, '0.05'],
    [50, '0.50'],
    [4999, '49.99'],
    [100_000, '1000.00'],
    [MAX_CENTS, '99999999.99'],
  ])('%i cents -> %s', (value, expected) => {
    expect(formatCentsForInput(value)).toBe(expected);
  });

  it('round-trips through parseMoney for every kind of amount', () => {
    for (const value of [0, 1, 9, 10, 99, 100, 101, 999, 1000, 4999, 123_456, 9_999_999_999]) {
      expect(cents(formatCentsForInput(value))).toBe(value);
    }
  });

  it('rejects anything that is not whole non-negative cents', () => {
    expect(() => formatCentsForInput(-1)).toThrow(TypeError);
    expect(() => formatCentsForInput(1.5)).toThrow(TypeError);
    expect(() => formatCentsForInput(Number.NaN)).toThrow(TypeError);
  });
});
