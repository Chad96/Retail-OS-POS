import { describe, expect, it } from 'vitest';
import { parkSaleBody } from './parked-sales.schema.js';
import { describeBasket } from './parked-sales.service.js';

const variantId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const branchId = '3f2504e0-4f89-41d3-9a0c-0305e82c3302';

describe('describeBasket', () => {
  it('lists up to three items', () => {
    expect(
      describeBasket([
        { name: 'Milk', quantity: 2 },
        { name: 'Bread', quantity: 1 },
      ]),
    ).toBe('2 x Milk, 1 x Bread');
  });

  it('says how many more there are', () => {
    const lines = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, quantity: 1 }));
    expect(describeBasket(lines)).toBe('1 x A, 1 x B, 1 x C and 2 more');
  });

  it('never runs past what the database allows', () => {
    const long = 'x'.repeat(150);
    const text = describeBasket([
      { name: long, quantity: 1 },
      { name: long, quantity: 1 },
    ]);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.endsWith('...')).toBe(true);
  });
});

describe('parkSaleBody', () => {
  const ok = { branchId, items: [{ variantId, quantity: 1 }] };

  it('accepts what is sold, with an optional label and discount', () => {
    expect(parkSaleBody.safeParse(ok).success).toBe(true);
    expect(
      parkSaleBody.safeParse({
        ...ok,
        label: 'Lady in the blue coat',
        discount: { type: 'percent', value: 10, reason: 'Loyal customer' },
      }).success,
    ).toBe(true);
  });

  it('refuses a price, total or other unknown field, exactly as a real sale does', () => {
    expect(
      parkSaleBody.safeParse({ ...ok, items: [{ variantId, quantity: 1, unitPriceCents: 1 }] })
        .success,
    ).toBe(false);
    expect(parkSaleBody.safeParse({ ...ok, totalCents: 100 }).success).toBe(false);
  });

  it('refuses an empty basket, the same item twice and a blank label', () => {
    expect(parkSaleBody.safeParse({ branchId, items: [] }).success).toBe(false);
    expect(
      parkSaleBody.safeParse({
        branchId,
        items: [
          { variantId, quantity: 1 },
          { variantId, quantity: 2 },
        ],
      }).success,
    ).toBe(false);
    expect(parkSaleBody.safeParse({ ...ok, label: '   ' }).success).toBe(false);
  });
});
