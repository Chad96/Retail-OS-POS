import { describe, expect, it } from 'vitest';
import { cashRefundRounding, planPayout, previewRefund } from './refund.js';

const line = (overrides = {}) => ({
  totalCents: 9998,
  vatCents: 1304,
  vatRateBps: 1500,
  quantity: 2,
  refundedQuantity: 0,
  refundQuantity: 2,
  ...overrides,
});

// These are the figures the database produces (see backend/tests/integration/refunds-api.test.ts).
describe('previewRefund', () => {
  it('gives back exactly what was paid, with its VAT, for a whole line', () => {
    expect(previewRefund([line()])).toEqual({
      lines: [{ totalCents: 9998, vatCents: 1304 }],
      totalCents: 9998,
      vatCents: 1304,
    });
  });

  it('splits an amount that does not divide evenly as 667, 666, 667 and loses no cent', () => {
    // 3 units sharing R20.00.
    const base = { totalCents: 2000, vatCents: 261, quantity: 3 };
    const first = previewRefund([line({ ...base, refundedQuantity: 0, refundQuantity: 1 })]);
    const second = previewRefund([line({ ...base, refundedQuantity: 1, refundQuantity: 1 })]);
    const third = previewRefund([line({ ...base, refundedQuantity: 2, refundQuantity: 1 })]);
    expect([first, second, third].map((r) => r.totalCents)).toEqual([667, 666, 667]);
    expect([first, second, third].reduce((sum, r) => sum + r.vatCents, 0)).toBe(261);
  });

  it('shares R99.99 over three units exactly', () => {
    const base = { totalCents: 9999, vatCents: 1304, quantity: 3 };
    const parts = [0, 1, 2].map((done) =>
      previewRefund([line({ ...base, refundedQuantity: done, refundQuantity: 1 })]),
    );
    expect(parts.map((p) => p.totalCents)).toEqual([3333, 3333, 3333]);
    expect(parts.reduce((sum, p) => sum + p.vatCents, 0)).toBe(1304);
  });

  it('refunds part of a weighed amount', () => {
    const result = previewRefund([
      line({ totalCents: 25000, vatCents: 3261, quantity: 2.5, refundQuantity: 0.5 }),
    ]);
    expect(result.totalCents).toBe(5000);
  });

  it('refunds nothing for a line with no quantity chosen, and adds up several lines', () => {
    const result = previewRefund([
      line({ totalCents: 5400, vatCents: 704, quantity: 1, refundQuantity: 1 }),
      line({ totalCents: 3600, vatCents: 470, quantity: 1, refundQuantity: 0 }),
    ]);
    expect(result.lines[1]).toEqual({ totalCents: 0, vatCents: 0 });
    expect(result.totalCents).toBe(5400);
  });

  it('carries no VAT for zero-rated goods', () => {
    const result = previewRefund([
      line({ totalCents: 2000, vatCents: 0, vatRateBps: 0, quantity: 1, refundQuantity: 1 }),
    ]);
    expect(result).toMatchObject({ totalCents: 2000, vatCents: 0 });
  });

  it('refuses more than was sold, counting what earlier refunds took back', () => {
    expect(() => previewRefund([line({ refundedQuantity: 1, refundQuantity: 2 })])).toThrow(
      RangeError,
    );
  });

  it('is exact for amounts too large for a double', () => {
    const result = previewRefund([
      line({
        totalCents: 9_999_999_999,
        vatCents: 1_304_347_826,
        quantity: 999_999,
        refundQuantity: 1,
      }),
    ]);
    expect(Number.isSafeInteger(result.totalCents)).toBe(true);
  });
});

describe('cash rounding of a refund', () => {
  it.each([
    [1001, -1],
    [1002, -2],
    [1003, 2],
    [1004, 1],
    [1000, 0],
    [9998, 2],
    [1, -1],
    [3, 2],
  ])('%s cents rounds by %s', (cents, expected) => {
    expect(cashRefundRounding(cents)).toBe(expected);
  });
});

describe('planPayout', () => {
  it('rounds an all-cash refund to 5 cents', () => {
    expect(planPayout({ totalCents: 1001, cardCents: 0 })).toEqual({
      roundingCents: -1,
      paidOutCents: 1000,
      cashCents: 1000,
      error: null,
    });
  });

  it('does not round when a card is part of it, and sends the rest as cash', () => {
    expect(planPayout({ totalCents: 5001, cardCents: 3000 })).toEqual({
      roundingCents: 0,
      paidOutCents: 5001,
      cashCents: 2001,
      error: null,
    });
  });

  it('flags a card amount larger than the refund', () => {
    expect(planPayout({ totalCents: 1000, cardCents: 1500 }).error).toMatch(/more than/);
  });
});
