import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { amountDue, cashRounding, priceCart } from './cart.js';

// What the DATABASE charged for each basket (tests/fixtures/pricing-vectors.json).
// The browser preview must agree with it to the cent, or the till would show one
// total and the customer would be charged another.
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../../tests/fixtures/pricing-vectors.json'),
    'utf8',
  ),
);

const rateOf = (tax = 'standard') => (tax === 'standard' ? vectors.standardRateBps : 0);

describe('priceCart() matches the database', () => {
  it('has a meaningful set of cases', () => {
    expect(vectors.cases.length).toBeGreaterThanOrEqual(15);
  });

  it.each(vectors.cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    const priced = priceCart({
      lines: c.lines.map((line) => ({
        unitPriceCents: line.priceCents,
        quantity: line.quantity,
        rateBps: rateOf(line.tax),
        discount: line.discount ?? null,
      })),
      discount: c.discount ?? null,
    });
    expect(priced.lines).toEqual(
      c.expected.lines.map((l) => ({
        grossCents: l.gross,
        discountCents: l.discount,
        totalCents: l.total,
        vatCents: l.vat,
      })),
    );
    expect({
      subtotalCents: priced.subtotalCents,
      discountCents: priced.discountCents,
      totalCents: priced.totalCents,
      vatCents: priced.vatCents,
    }).toEqual({
      subtotalCents: c.expected.subtotal,
      discountCents: c.expected.discount,
      totalCents: c.expected.total,
      vatCents: c.expected.vat,
    });
  });
});

describe('priceCart() invariants', () => {
  /** A small deterministic generator, so a failure can be reproduced. */
  const random = (() => {
    let seed = 20261127;
    return () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
  })();
  const pick = (/** @type {number} */ n) => Math.floor(random() * n);

  it('always adds up exactly, for thousands of random baskets', () => {
    for (let run = 0; run < 3000; run++) {
      const lines = Array.from({ length: 1 + pick(8) }, () => ({
        unitPriceCents: 1 + pick(500000),
        quantity: (1 + pick(5000)) / 1000,
        rateBps: [0, 1500, 1500, 1500][pick(4)] ?? 0,
        discount: pick(4) === 0 ? { type: 'percent', value: (1 + pick(10000)) / 100 } : null,
      }));
      const discount = pick(3) === 0 ? { type: 'percent', value: (1 + pick(5000)) / 100 } : null;
      const priced = priceCart({ lines, discount });

      const sum = (/** @type {'grossCents' | 'discountCents' | 'totalCents' | 'vatCents'} */ key) =>
        priced.lines.reduce((total, line) => total + line[key], 0);
      expect(sum('grossCents')).toBe(priced.subtotalCents);
      expect(sum('discountCents')).toBe(priced.discountCents);
      expect(sum('totalCents')).toBe(priced.totalCents);
      expect(sum('vatCents')).toBe(priced.vatCents);
      for (const line of priced.lines) {
        expect(line.totalCents).toBe(line.grossCents - line.discountCents);
        expect(line.totalCents).toBeGreaterThanOrEqual(0);
        expect(line.vatCents).toBeLessThanOrEqual(line.totalCents);
      }
      expect(priced.totalCents).toBe(priced.subtotalCents - priced.discountCents);
    }
  });

  it('shares a whole-sale discount exactly, whatever the remainder', () => {
    for (let discountCents = 1; discountCents <= 60; discountCents++) {
      const priced = priceCart({
        lines: [101, 100, 99, 250, 7].map((price) => ({
          unitPriceCents: price,
          quantity: 1,
          rateBps: 1500,
        })),
        discount: { type: 'amount', value: discountCents },
      });
      expect(priced.discountCents).toBe(discountCents);
      expect(priced.lines.every((line) => line.totalCents >= 0)).toBe(true);
    }
  });

  it('prices an empty basket as nothing', () => {
    expect(priceCart({ lines: [], discount: null })).toEqual({
      lines: [],
      subtotalCents: 0,
      discountCents: 0,
      totalCents: 0,
      vatCents: 0,
    });
  });

  it('refuses nonsense instead of showing a wrong total', () => {
    const line = { unitPriceCents: 1000, quantity: 1, rateBps: 1500 };
    expect(() => priceCart({ lines: [{ ...line, quantity: 0 }] })).toThrow(RangeError);
    expect(() => priceCart({ lines: [{ ...line, quantity: -1 }] })).toThrow(RangeError);
    expect(() => priceCart({ lines: [{ ...line, quantity: 1.0005 }] })).toThrow(RangeError);
    expect(() =>
      priceCart({ lines: [{ ...line, discount: { type: 'amount', value: 1001 } }] }),
    ).toThrow(RangeError);
    expect(() => priceCart({ lines: [line], discount: { type: 'amount', value: 1001 } })).toThrow(
      RangeError,
    );
    expect(() => priceCart({ lines: [line], discount: { type: 'amount', value: 10.5 } })).toThrow(
      RangeError,
    );
  });
});

describe('cash rounding', () => {
  it.each([
    [4995, 0],
    [4996, -1],
    [4997, -2],
    [4998, 2],
    [4999, 1],
    [5000, 0],
    [1, -1],
    [2, -2],
    [3, 2],
    [0, 0],
  ])('rounds %i by %i', (total, rounding) => {
    expect(cashRounding(total)).toBe(rounding);
  });

  it('rounds only when the whole sale is paid in cash', () => {
    expect(amountDue(4997, true)).toEqual({ roundingCents: -2, dueCents: 4995 });
    expect(amountDue(4997, false)).toEqual({ roundingCents: 0, dueCents: 4997 });
    expect(amountDue(4998, true)).toEqual({ roundingCents: 2, dueCents: 5000 });
  });

  it('always leaves an amount due that is a multiple of 5', () => {
    for (let total = 0; total < 2000; total++) {
      expect(amountDue(total, true).dueCents % 5).toBe(0);
      expect(Math.abs(cashRounding(total))).toBeLessThanOrEqual(2);
    }
  });
});
