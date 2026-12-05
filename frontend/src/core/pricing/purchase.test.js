import { describe, expect, it } from 'vitest';
import { needsApproval, purchaseLineTotal, purchaseOrderTotal } from './purchase.js';

// These are the figures the database produces (see backend/tests/integration/purchase-orders-api.test.ts).
describe('purchaseLineTotal', () => {
  it('multiplies a whole quantity exactly', () => {
    expect(purchaseLineTotal(4500, 10)).toBe(45000);
  });

  it('rounds half up: 2.5 x R19.99 is R49.975, so R49.98', () => {
    expect(purchaseLineTotal(1999, 2.5)).toBe(4998);
  });

  it('works with weights', () => {
    expect(purchaseLineTotal(12999, 0.125)).toBe(1625); // 1624.875 -> 1625
    expect(purchaseLineTotal(100, 0.001)).toBe(0); // 0.1 cent rounds down
    expect(purchaseLineTotal(500, 0.001)).toBe(1); // 0.5 cent rounds up
  });

  it('is exact up to the cap, and refuses what the server would refuse', () => {
    expect(purchaseLineTotal(9_999_999_999, 1)).toBe(9_999_999_999);
    expect(purchaseLineTotal(3_333_333_333, 3)).toBe(9_999_999_999);
    // One cent over the cap, and a line far beyond what a number could hold exactly.
    expect(() => purchaseLineTotal(5_000_000_000, 2.0002)).toThrow(/too large/);
    expect(() => purchaseLineTotal(9_999_999_999, 999_999)).toThrow(/too large/);
  });

  it('costs nothing for a free item', () => {
    expect(purchaseLineTotal(0, 50)).toBe(0);
  });

  it('refuses a cost that is not whole cents and a quantity that is not above zero', () => {
    expect(() => purchaseLineTotal(10.5, 1)).toThrow(RangeError);
    expect(() => purchaseLineTotal(-1, 1)).toThrow(RangeError);
    expect(() => purchaseLineTotal(100, 0)).toThrow(RangeError);
    expect(() => purchaseLineTotal(100, -2)).toThrow(RangeError);
  });
});

describe('purchaseOrderTotal', () => {
  it('adds up the line totals, each rounded on its own', () => {
    const result = purchaseOrderTotal([
      { unitCostCents: 4500, quantity: 10 },
      { unitCostCents: 1999, quantity: 2.5 },
    ]);
    expect(result).toEqual({ lines: [45000, 4998], totalCents: 49998 });
  });

  it('refuses an order whose lines together pass the cap', () => {
    expect(() =>
      purchaseOrderTotal([
        { unitCostCents: 6_000_000_000, quantity: 1 },
        { unitCostCents: 6_000_000_000, quantity: 1 },
      ]),
    ).toThrow(/too large/);
  });

  it('is zero for no lines', () => {
    expect(purchaseOrderTotal([])).toEqual({ lines: [], totalCents: 0 });
  });
});

describe('needsApproval', () => {
  it('is for orders ABOVE the threshold, not at it', () => {
    expect(needsApproval(500001, 500000)).toBe(true);
    expect(needsApproval(500000, 500000)).toBe(false);
    expect(needsApproval(1, 500000)).toBe(false);
  });

  it('makes every order wait when the threshold is 0', () => {
    expect(needsApproval(1, 0)).toBe(true);
    expect(needsApproval(0, 0)).toBe(false);
  });
});
