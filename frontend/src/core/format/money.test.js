import { describe, expect, it } from 'vitest';
import { formatMoney } from './money.js';

// Intl output uses non-breaking spaces; normalise them for readable assertions.
const plain = (value) => value.replace(/\s/g, ' ');

describe('formatMoney()', () => {
  it('formats integer cents as South African rand', () => {
    expect(plain(formatMoney(0))).toBe('R 0,00');
    expect(plain(formatMoney(24_999))).toBe('R 249,99');
    expect(plain(formatMoney(123_456_789))).toBe('R 1 234 567,89');
  });

  it('formats negative amounts (refunds)', () => {
    expect(plain(formatMoney(-1500))).toContain('15,00');
    expect(formatMoney(-1500)).toMatch(/-/);
  });

  it('rejects non-integer amounts so floats never sneak in as money', () => {
    expect(() => formatMoney(12.5)).toThrow(TypeError);
    expect(() => formatMoney(Number.NaN)).toThrow(TypeError);
  });
});
