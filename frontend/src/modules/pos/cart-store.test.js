import { describe, expect, it, vi } from 'vitest';
import { createCartStore, MAX_QUANTITY } from './cart-store.js';

const tea = {
  variantId: 'v-tea',
  productId: 'p-tea',
  name: 'Rooibos tea',
  sku: 'TEA-80',
  unit: 'each',
  unitPriceCents: 4999,
  rateBps: 1500,
  tracksStock: true,
};
const meal = {
  variantId: 'v-meal',
  productId: 'p-meal',
  name: 'Maize meal 5kg',
  sku: 'MAIZE-5',
  unit: 'each',
  unitPriceCents: 6999,
  rateBps: 0,
  tracksStock: true,
};
const biltong = {
  variantId: 'v-bil',
  productId: 'p-bil',
  name: 'Biltong',
  sku: 'BIL',
  unit: 'kg',
  unitPriceCents: 38999,
  rateBps: 1500,
  tracksStock: false,
};

describe('the basket', () => {
  it('starts empty and prices as nothing', () => {
    const cart = createCartStore();
    expect(cart.size).toBe(0);
    expect(cart.priced()).toMatchObject({
      totalCents: 0,
      vatCents: 0,
      discountCents: 0,
      lines: [],
    });
  });

  it('adds an item, and one more of the same item when scanned again', () => {
    const cart = createCartStore();
    cart.add(tea);
    cart.add(tea);
    cart.add(meal);
    expect(cart.size).toBe(2);
    expect(cart.lines.map((l) => [l.variantId, l.quantity])).toEqual([
      ['v-tea', 2],
      ['v-meal', 1],
    ]);
    expect(cart.priced().totalCents).toBe(2 * 4999 + 6999);
  });

  it('prices with VAT per line, using the same rules as the server', () => {
    const cart = createCartStore();
    cart.add(tea, 2); // R99.98 incl. -> VAT 13.04
    cart.add(meal); // zero-rated
    const priced = cart.priced();
    expect(priced.lines.map((l) => l.vatCents)).toEqual([1304, 0]);
    expect(priced.vatCents).toBe(1304);
    expect(priced.totalCents).toBe(9998 + 6999);
  });

  it('weighs items by decimal quantity', () => {
    const cart = createCartStore();
    cart.add(biltong, 0.35);
    expect(cart.priced().totalCents).toBe(13650);
    cart.setQuantity('v-bil', 1.125);
    expect(cart.lines[0]?.quantity).toBe(1.125);
  });

  it('changes quantity, and removes the line when the quantity reaches zero', () => {
    const cart = createCartStore();
    cart.add(tea, 3);
    cart.setQuantity('v-tea', 5);
    expect(cart.lines[0]?.quantity).toBe(5);
    cart.setQuantity('v-tea', 0);
    expect(cart.size).toBe(0);
    cart.add(tea);
    cart.setQuantity('v-tea', -2);
    expect(cart.size).toBe(0);
  });

  it('never holds more than the server allows on a line', () => {
    const cart = createCartStore();
    cart.add(tea, MAX_QUANTITY);
    cart.add(tea, 5);
    expect(cart.lines[0]?.quantity).toBe(MAX_QUANTITY);
  });

  it('removes a line and clears the basket (and its discounts)', () => {
    const cart = createCartStore();
    cart.add(tea);
    cart.add(meal);
    cart.remove('v-tea');
    expect(cart.lines.map((l) => l.variantId)).toEqual(['v-meal']);
    cart.setSaleDiscount({ type: 'percent', value: 10 });
    cart.clear();
    expect(cart.size).toBe(0);
    expect(cart.saleDiscount).toBeNull();
  });

  it('ignores changes to items that are not in the basket', () => {
    const cart = createCartStore();
    cart.setQuantity('nope', 3);
    cart.remove('nope');
    cart.setLineDiscount('nope', { type: 'percent', value: 10 });
    cart.setAvailable('nope', 5);
    expect(cart.size).toBe(0);
  });
});

describe('discounts', () => {
  it('applies a line discount and works VAT out on what is left', () => {
    const cart = createCartStore();
    cart.add({ ...tea, unitPriceCents: 10000 });
    cart.setLineDiscount('v-tea', { type: 'percent', value: 10 });
    expect(cart.priced()).toMatchObject({ discountCents: 1000, totalCents: 9000, vatCents: 1174 });
  });

  it('shares a whole-sale discount across the lines', () => {
    const cart = createCartStore();
    for (const id of ['a', 'b', 'c']) {
      cart.add({ ...tea, variantId: id, unitPriceCents: 100 });
    }
    cart.setSaleDiscount({ type: 'amount', value: 100, reason: 'Loyal customer' });
    const priced = cart.priced();
    expect(priced.lines.map((l) => l.discountCents)).toEqual([34, 33, 33]);
    expect(priced.discountCents).toBe(100);
    expect(priced.totalCents).toBe(200);
  });

  it('removes a discount that stops fitting, and says so once', () => {
    const cart = createCartStore();
    cart.add({ ...tea, unitPriceCents: 1000 }, 3); // R30.00
    cart.setLineDiscount('v-tea', { type: 'amount', value: 2500 });
    expect(cart.priced().totalCents).toBe(500);
    cart.setQuantity('v-tea', 1); // R10.00: a R25 discount no longer fits
    expect(cart.lines[0]?.discount).toBeNull();
    expect(cart.priced().totalCents).toBe(1000);
    expect(cart.takeNotice()).toContain('Rooibos tea');
    expect(cart.takeNotice()).toBeNull();
  });

  it('removes a whole-sale discount that stops fitting', () => {
    const cart = createCartStore();
    cart.add({ ...tea, unitPriceCents: 1000 }, 2);
    cart.setSaleDiscount({ type: 'amount', value: 1500 });
    cart.setQuantity('v-tea', 1);
    expect(cart.saleDiscount).toBeNull();
    expect(cart.takeNotice()).toContain('discount on the sale');
  });
});

describe('what is sent to the server', () => {
  it('sends only what is sold and how it is discounted, never a price or total', () => {
    const cart = createCartStore();
    cart.add(tea, 2);
    cart.add(meal);
    cart.setLineDiscount('v-meal', { type: 'percent', value: 5 });
    cart.setSaleDiscount({ type: 'amount', value: 100, reason: 'Damaged box' });
    const request = cart.toRequest();
    expect(request).toEqual({
      items: [
        { variantId: 'v-tea', quantity: 2 },
        { variantId: 'v-meal', quantity: 1, discount: { type: 'percent', value: 5 } },
      ],
      discount: { type: 'amount', value: 100, reason: 'Damaged box' },
    });
    const text = JSON.stringify(request);
    for (const forbidden of ['unitPrice', 'price', 'total', 'vat', 'rate', 'sku', 'name']) {
      expect(text.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });

  it('omits the discount when there is none', () => {
    const cart = createCartStore();
    cart.add(tea);
    expect(cart.toRequest()).toEqual({ items: [{ variantId: 'v-tea', quantity: 1 }] });
  });
});

describe('stock availability', () => {
  it('remembers how many the branch has counted', () => {
    const cart = createCartStore();
    cart.add(tea, 3);
    expect(cart.lines[0]?.available).toBeNull();
    cart.setAvailable('v-tea', 2);
    expect(cart.lines[0]?.available).toBe(2);
  });
});

describe('listeners', () => {
  it('tell the screen about every change, and can be removed', () => {
    const cart = createCartStore();
    const listener = vi.fn();
    const stop = cart.subscribe(listener);
    cart.add(tea);
    cart.setQuantity('v-tea', 2);
    cart.clear();
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    cart.add(tea);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('the amount a whole-sale discount comes off', () => {
  it('is the basket after line discounts, ignoring any whole-sale discount already given', () => {
    const cart = createCartStore();
    cart.add({ ...tea, unitPriceCents: 2000 });
    cart.add({ ...meal, unitPriceCents: 2000 });
    cart.setLineDiscount('v-tea', { type: 'amount', value: 500 });
    expect(cart.netBeforeSaleDiscount()).toBe(3500);
    cart.setSaleDiscount({ type: 'amount', value: 700 });
    expect(cart.netBeforeSaleDiscount()).toBe(3500);
    expect(cart.priced().totalCents).toBe(2800);
  });
});

describe('taking a parked sale back', () => {
  it('replaces the basket with the parked items, at the prices the server just read', () => {
    const cart = createCartStore();
    cart.add(biltong); // whatever was there is replaced
    cart.restore({
      lines: [
        { product: { ...tea, unitPriceCents: 5500 }, quantity: 2 },
        { product: meal, quantity: 1 },
      ],
    });
    expect(cart.size).toBe(2);
    expect(cart.lines.map((l) => l.variantId)).toEqual(['v-tea', 'v-meal']);
    // 2 x R55.00 + R69.99, the NEW tea price, not the one it had when parked.
    expect(cart.priced().totalCents).toBe(2 * 5500 + 6999);
  });

  it('brings back line and whole-sale discounts', () => {
    const cart = createCartStore();
    cart.restore({
      lines: [
        { product: tea, quantity: 1, discount: { type: 'percent', value: 10 } },
        { product: meal, quantity: 1 },
      ],
      discount: { type: 'amount', value: 500, reason: 'Regular' },
    });
    expect(cart.lines[0]?.discount).toEqual({ type: 'percent', value: 10 });
    expect(cart.saleDiscount).toEqual({ type: 'amount', value: 500, reason: 'Regular' });
    expect(cart.toRequest()).toMatchObject({
      items: [
        { variantId: 'v-tea', quantity: 1, discount: { type: 'percent', value: 10 } },
        { variantId: 'v-meal', quantity: 1 },
      ],
      discount: { type: 'amount', value: 500, reason: 'Regular' },
    });
  });

  it('drops a discount that no longer fits the new price, and says so', () => {
    const cart = createCartStore();
    // R60 off an item that now costs R20: the discount cannot stand.
    cart.restore({
      lines: [
        {
          product: { ...tea, unitPriceCents: 2000 },
          quantity: 1,
          discount: { type: 'amount', value: 6000 },
        },
      ],
    });
    expect(cart.lines[0]?.discount).toBeNull();
    expect(cart.takeNotice()).toMatch(/discount on Rooibos tea was removed/);
    expect(cart.priced().totalCents).toBe(2000);
  });

  it('tells listeners once and never carries stock counts across', () => {
    const cart = createCartStore();
    cart.add(tea);
    cart.setAvailable('v-tea', 3);
    const listener = vi.fn();
    cart.subscribe(listener);
    cart.restore({ lines: [{ product: tea, quantity: 1 }] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(cart.lines[0]?.available).toBeNull();
  });
});

describe('a customer and a loyalty reward on the basket', () => {
  const reward = { id: 'r1', name: 'R10 off', pointsCost: 100, discountCents: 1000 };

  it('has no customer by default, and forgets them when the sale is cleared', () => {
    const cart = createCartStore();
    expect(cart.customer).toBeNull();
    cart.setCustomer({ id: 'c1', name: 'Thandi' });
    expect(cart.customer).toMatchObject({ id: 'c1', name: 'Thandi' });
    cart.clear();
    expect(cart.customer).toBeNull();
  });

  it('shows a reward as the sale discount, but never sends the discount to the server', () => {
    const cart = createCartStore();
    cart.add(tea, 2); // R99.98
    cart.setCustomer({ id: 'c1', name: 'Thandi', loyaltyEnrolled: true, loyaltyPoints: 150 });
    cart.setReward(reward);
    expect(cart.reward).toEqual(reward);
    expect(cart.priced().discountCents).toBe(1000);
    expect(cart.priced().totalCents).toBe(8998);
    // The request carries WHAT is sold; the server works the reward's discount out itself.
    expect(cart.toRequest().discount).toBeUndefined();
    cart.setReward(null);
    expect(cart.priced().discountCents).toBe(0);
  });

  it('drops the reward when another discount is chosen, or the customer changes', () => {
    const cart = createCartStore();
    cart.add(tea, 2);
    cart.setCustomer({ id: 'c1', name: 'Thandi', loyaltyEnrolled: true, loyaltyPoints: 150 });
    cart.setReward(reward);
    cart.setSaleDiscount({ type: 'amount', value: 500, reason: 'Loyal' });
    expect(cart.reward).toBeNull();
    expect(cart.toRequest().discount).toMatchObject({ type: 'amount', value: 500 });

    cart.setReward(reward);
    cart.setLineDiscount('v-tea', { type: 'percent', value: 5 });
    expect(cart.reward).toBeNull();
    expect(cart.saleDiscount).toBeNull();

    cart.setLineDiscount('v-tea', null);
    cart.setReward(reward);
    cart.setCustomer({ id: 'c2', name: 'Pieter', loyaltyEnrolled: true, loyaltyPoints: 400 });
    expect(cart.reward).toBeNull();
    expect(cart.priced().discountCents).toBe(0);
  });

  it('removes a reward worth more than the sale, and says so', () => {
    const cart = createCartStore();
    cart.add(tea, 2);
    cart.setReward({ ...reward, discountCents: 50_000 });
    expect(cart.reward).toBeNull();
    expect(cart.takeNotice()).toMatch(/reward was removed/);
    expect(cart.priced().totalCents).toBe(9998);
  });
});
