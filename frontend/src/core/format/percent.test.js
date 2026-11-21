import { describe, expect, it } from 'vitest';
import { formatBps, parsePercentToBps } from './percent.js';

const bps = (text) => {
  const result = parsePercentToBps(text);
  return result.ok ? result.rateBps : `ERROR: ${result.message}`;
};

describe('parsePercentToBps()', () => {
  it.each([
    ['15', 1500],
    ['15%', 1500],
    [' 15 % ', 1500],
    ['15.5', 1550],
    ['15,5', 1550],
    ['15.25', 1525],
    ['0', 0],
    ['100', 10_000],
    ['7.5', 750],
    ['0.01', 1],
  ])('reads %j as %i basis points', (text, expected) => {
    expect(bps(text)).toBe(expected);
  });

  it.each(['', 'abc', '-5', '15.555', '101', '100.01', '1,500', '15%%x'])('refuses %j', (text) => {
    expect(bps(text)).toMatch(/^ERROR/);
  });

  it('gives a plain-language reason', () => {
    expect(bps('abc')).toMatch(/Enter a rate such as 15/);
    expect(bps('150')).toMatch(/cannot be more than 100%/);
  });
});

describe('formatBps()', () => {
  it.each([
    [1500, '15%'],
    [1550, '15.5%'],
    [1525, '15.25%'],
    [0, '0%'],
    [10_000, '100%'],
    [5, '0.05%'],
    [700, '7%'],
  ])('%i -> %s', (value, expected) => {
    expect(formatBps(value)).toBe(expected);
  });

  it('round-trips with parsePercentToBps', () => {
    for (const value of [0, 1, 5, 99, 100, 500, 1500, 1550, 1525, 10_000]) {
      expect(bps(formatBps(value))).toBe(value);
    }
  });

  it('rejects anything that is not whole basis points', () => {
    expect(() => formatBps(-1)).toThrow(TypeError);
    expect(() => formatBps(15.5)).toThrow(TypeError);
  });
});
