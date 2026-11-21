import { describe, expect, it } from 'vitest';
import { MAX_MONEY_CENTS, rateOn, todayIn, vatBreakdown, vatPortionCents } from './vat.js';

describe('vatPortionCents()', () => {
  it.each([
    // [inclusive cents, rate bps, expected VAT cents]
    [11_500, 1500, 1500], // R115.00 -> R15.00 VAT exactly
    [10_000, 1500, 1304], // 1304.35 -> 1304
    [9_999, 1500, 1304], // 1304.26 -> 1304
    [100, 1500, 13], // 13.04 -> 13
    [1, 1500, 0], // 0.13 -> 0
    [0, 1500, 0],
    [2_300, 1500, 300], // R23.00 -> R3.00 exactly
    [50_000, 0, 0], // zero-rated / exempt
    [1_000, 1000, 91], // 90.909 -> 91
    [MAX_MONEY_CENTS, 1500, 1_304_347_826], // largest allowed price stays exact
  ])('%i cents at %i bps contains %i cents of VAT', (inclusive, rate, expected) => {
    expect(vatPortionCents(inclusive, rate)).toBe(expected);
  });

  it('rounds an exact half-cent up', () => {
    // inclusive 23 at 15%: 23*1500/11500 = 3.0 exactly; find a true half:
    // inclusive 1 at 10000 bps (100%): vat = 1*10000/20000 = 0.5 -> 1
    expect(vatPortionCents(1, 10_000)).toBe(1);
    // inclusive 3 at 10000 bps: 1.5 -> 2
    expect(vatPortionCents(3, 10_000)).toBe(2);
    // inclusive 2 at 10000 bps: exactly 1
    expect(vatPortionCents(2, 10_000)).toBe(1);
  });

  it('never exceeds the price and never goes negative', () => {
    for (let price = 0; price <= 3_000; price += 7) {
      for (const rate of [0, 500, 1500, 10_000]) {
        const vat = vatPortionCents(price, rate);
        expect(vat).toBeGreaterThanOrEqual(0);
        expect(vat).toBeLessThanOrEqual(price);
      }
    }
  });

  it('is monotonic: a higher price never has less VAT', () => {
    let previous = 0;
    for (let price = 0; price <= 5_000; price += 1) {
      const vat = vatPortionCents(price, 1500);
      expect(vat).toBeGreaterThanOrEqual(previous);
      previous = vat;
    }
  });

  it('rejects anything that is not exact integer cents / basis points', () => {
    expect(() => vatPortionCents(10.5, 1500)).toThrow(RangeError);
    expect(() => vatPortionCents(-1, 1500)).toThrow(RangeError);
    expect(() => vatPortionCents(Number.NaN, 1500)).toThrow(RangeError);
    expect(() => vatPortionCents(MAX_MONEY_CENTS + 1, 1500)).toThrow(RangeError);
    expect(() => vatPortionCents(100, 15.5)).toThrow(RangeError);
    expect(() => vatPortionCents(100, -1)).toThrow(RangeError);
    expect(() => vatPortionCents(100, 10_001)).toThrow(RangeError);
  });
});

describe('vatBreakdown()', () => {
  it('always adds back to the price exactly', () => {
    for (const price of [1, 99, 100, 1_234, 9_999, 123_456, 5_000_000]) {
      const b = vatBreakdown(price, 1500);
      expect(b.exclusiveCents + b.vatCents).toBe(price);
      expect(b.inclusiveCents).toBe(price);
    }
  });

  it('reports R115.00 as R100.00 + R15.00', () => {
    expect(vatBreakdown(11_500, 1500)).toEqual({
      inclusiveCents: 11_500,
      exclusiveCents: 10_000,
      vatCents: 1_500,
      rateBps: 1500,
    });
  });
});

describe('rateOn()', () => {
  const rates = [
    { rateBps: 1400, effectiveFrom: '2000-01-01' },
    { rateBps: 1500, effectiveFrom: '2018-04-01' },
    { rateBps: 1600, effectiveFrom: '2030-01-01' },
  ];

  it('picks the latest rate that has already started', () => {
    expect(rateOn(rates, '2026-11-22')?.rateBps).toBe(1500);
    expect(rateOn(rates, '2018-04-01')?.rateBps).toBe(1500); // effective on its first day
    expect(rateOn(rates, '2018-03-31')?.rateBps).toBe(1400);
    expect(rateOn(rates, '2030-01-01')?.rateBps).toBe(1600);
  });

  it('ignores future rates and works regardless of input order', () => {
    expect(rateOn([...rates].reverse(), '2029-12-31')?.rateBps).toBe(1500);
  });

  it('returns null when no rate has started yet or there are none', () => {
    expect(rateOn(rates, '1999-12-31')).toBeNull();
    expect(rateOn([], '2026-11-22')).toBeNull();
  });
});

describe('todayIn()', () => {
  it('uses the business’s calendar day, not the server’s', () => {
    // 22:30 UTC on 22 Nov is already 00:30 on 23 Nov in Johannesburg (UTC+2).
    const instant = new Date('2026-11-22T22:30:00Z');
    expect(todayIn('Africa/Johannesburg', instant)).toBe('2026-11-23');
    expect(todayIn('UTC', instant)).toBe('2026-11-22');
    expect(todayIn('America/Los_Angeles', instant)).toBe('2026-11-22');
  });

  it('falls back to UTC for an unknown time zone instead of failing', () => {
    expect(todayIn('Not/AZone', new Date('2026-11-22T10:00:00Z'))).toBe('2026-11-22');
  });
});
