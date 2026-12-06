import { priceCart } from '../../core/pricing/cart.js';

/**
 * The basket being built at the till.
 *
 * Everything shown here is a PREVIEW priced with the same rules as the server
 * (core/pricing/cart.js). When the sale is completed the server prices it
 * again from its own data and the receipt shows the server's numbers.
 *
 * @typedef {{ type: 'percent' | 'amount', value: number }} Discount
 * @typedef {{
 *   variantId: string,
 *   productId: string,
 *   name: string,
 *   sku: string,
 *   unit: string,
 *   unitPriceCents: number,
 *   rateBps: number,
 *   tracksStock: boolean,
 *   imageUrl?: string | null,
 * }} CartProduct
 * @typedef {CartProduct & {
 *   quantity: number,
 *   discount: Discount | null,
 *   available: number | null,
 * }} CartItem
 * @typedef {{ type: 'percent' | 'amount', value: number, reason?: string }} SaleDiscount
 */

/** The largest quantity one line can hold (the server allows 999,999). */
export const MAX_QUANTITY = 999_999;

export function createCartStore() {
  /** @type {Map<string, CartItem>} */
  const items = new Map();
  /** @type {SaleDiscount | null} */
  let saleDiscount = null;
  /**
   * Who the sale is for, if anyone: a walk-in sale has no customer.
   * @type {{ id: string, name: string, loyaltyEnrolled?: boolean, loyaltyPoints?: number } | null}
   */
  let customer = null;
  /**
   * A loyalty reward being redeemed. It shows as the sale discount, but the server works out the
   * real discount from the reward itself and refuses to combine it with any other discount.
   * @type {{ id: string, name: string, pointsCost: number, discountCents: number } | null}
   */
  let reward = null;
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** A note about something the store changed by itself, shown once. */
  let notice = null;

  const emit = () => listeners.forEach((listener) => listener());

  /** @param {number} quantity */
  const clampQuantity = (quantity) => Math.min(MAX_QUANTITY, Math.round(quantity * 1000) / 1000);

  /**
   * A discount can stop making sense when the basket changes (a fixed R50 off a
   * line whose quantity just went down). Rather than show a wrong total, the
   * offending discount is removed, and the person is told.
   */
  function settle() {
    for (;;) {
      try {
        priceCart({ lines: lineInputs(), discount: saleDiscount });
        return;
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        const withDiscount = [...items.values()].find((item) => item.discount);
        if (withDiscount) {
          withDiscount.discount = null;
          notice = `The discount on ${withDiscount.name} was removed because it no longer fits.`;
        } else if (saleDiscount) {
          saleDiscount = null;
          notice = reward
            ? 'The reward was removed because it is worth more than the sale.'
            : 'The discount on the sale was removed because it no longer fits.';
          reward = null;
        } else {
          throw error;
        }
      }
    }
  }

  function lineInputs() {
    return [...items.values()].map((item) => ({
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      rateBps: item.rateBps,
      discount: item.discount,
    }));
  }

  return {
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Adds a product, or one more of it if it is already in the basket. */
    add(/** @type {CartProduct} */ product, quantity = 1) {
      const existing = items.get(product.variantId);
      if (existing) {
        existing.quantity = clampQuantity(existing.quantity + quantity);
      } else {
        items.set(product.variantId, {
          ...product,
          quantity: clampQuantity(quantity),
          discount: null,
          available: null,
        });
      }
      settle();
      emit();
    },

    setQuantity(/** @type {string} */ variantId, /** @type {number} */ quantity) {
      const item = items.get(variantId);
      if (!item) return;
      if (!(quantity > 0)) {
        items.delete(variantId);
      } else {
        item.quantity = clampQuantity(quantity);
      }
      settle();
      emit();
    },

    remove(/** @type {string} */ variantId) {
      items.delete(variantId);
      settle();
      emit();
    },

    setLineDiscount(/** @type {string} */ variantId, /** @type {Discount | null} */ discount) {
      const item = items.get(variantId);
      if (!item) return;
      // A reward cannot be combined with another discount.
      if (reward && discount) {
        reward = null;
        saleDiscount = null;
      }
      item.discount = discount;
      settle();
      emit();
    },

    setSaleDiscount(/** @type {SaleDiscount | null} */ discount) {
      reward = null;
      saleDiscount = discount;
      settle();
      emit();
    },

    /** How many of an item the branch has counted, once known. */
    setAvailable(/** @type {string} */ variantId, /** @type {number | null} */ available) {
      const item = items.get(variantId);
      if (!item) return;
      item.available = available;
      emit();
    },

    clear() {
      items.clear();
      saleDiscount = null;
      customer = null;
      reward = null;
      emit();
    },

    setCustomer(
      /** @type {{ id: string, name: string, loyaltyEnrolled?: boolean, loyaltyPoints?: number } | null} */ next,
    ) {
      // A reward belongs to the customer it was chosen for.
      if (reward) {
        reward = null;
        saleDiscount = null;
      }
      customer = next;
      settle();
      emit();
    },

    /** Redeems a reward on this sale (or removes it with null). */
    setReward(
      /** @type {{ id: string, name: string, pointsCost: number, discountCents: number } | null} */ next,
    ) {
      reward = next;
      saleDiscount = next
        ? { type: 'amount', value: next.discountCents, reason: `Loyalty reward: ${next.name}` }
        : null;
      settle();
      emit();
    },

    get reward() {
      return reward;
    },

    /**
     * Replaces the basket with one taken back from parking. The products carry
     * TODAY's price and VAT rate (the server re-read them), so a parked sale
     * never brings a stale price back. A discount that no longer fits the new
     * prices is dropped by `settle`, with a notice.
     *
     * @param {{
     *   lines: Array<{ product: CartProduct, quantity: number, discount?: Discount | null }>,
     *   discount?: SaleDiscount | null,
     * }} basket
     */
    restore({ lines, discount }) {
      items.clear();
      for (const line of lines) {
        items.set(line.product.variantId, {
          ...line.product,
          quantity: clampQuantity(line.quantity),
          discount: line.discount ?? null,
          available: null,
        });
      }
      saleDiscount = discount ?? null;
      reward = null;
      settle();
      emit();
    },

    /** The message about anything changed automatically, once. */
    takeNotice() {
      const message = notice;
      notice = null;
      return message;
    },

    get saleDiscount() {
      return saleDiscount;
    },

    get customer() {
      return customer;
    },

    /** Number of lines in the basket. */
    get size() {
      return items.size;
    },

    /** Units in the basket (a weighed item counts once). */
    get lines() {
      return [...items.values()];
    },

    /** The basket priced for display. */
    priced() {
      const lines = [...items.values()];
      const priced = priceCart({ lines: lineInputs(), discount: saleDiscount });
      return {
        lines: lines.map((item, i) => ({
          item,
          .../** @type {NonNullable<typeof priced.lines[number]>} */ (priced.lines[i]),
        })),
        subtotalCents: priced.subtotalCents,
        discountCents: priced.discountCents,
        totalCents: priced.totalCents,
        vatCents: priced.vatCents,
      };
    },

    /**
     * What the basket comes to before any whole-sale discount: the amount a
     * whole-sale discount is taken off.
     */
    netBeforeSaleDiscount() {
      return priceCart({ lines: lineInputs(), discount: null }).totalCents;
    },

    /** The request body's items and discount: WHAT is sold, never a price. */
    toRequest() {
      return {
        items: [...items.values()].map((item) => ({
          variantId: item.variantId,
          quantity: item.quantity,
          ...(item.discount
            ? { discount: { type: item.discount.type, value: item.discount.value } }
            : {}),
        })),
        // A reward's discount is worked out by the server from the reward, never sent.
        ...(saleDiscount && !reward
          ? {
              discount: {
                type: saleDiscount.type,
                value: saleDiscount.value,
                ...(saleDiscount.reason ? { reason: saleDiscount.reason } : {}),
              },
            }
          : {}),
      };
    },
  };
}
