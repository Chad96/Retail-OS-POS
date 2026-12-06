import { amountDue, priceCart } from '../pricing/cart.js';

/**
 * Turns a basket into an offline sale to keep on the device.
 *
 * The figures here are a PREVIEW for the provisional receipt, worked out with the same
 * rules as the till's normal preview. The server prices the sale again when it arrives,
 * from the same catalogue, and its numbers (and its invoice number) are the real ones.
 *
 * @typedef {{
 *   lines: Array<{ description: string, sku: string, unit: string, quantity: number,
 *                  unitPriceCents: number, totalCents: number, vatCents: number, rateBps: number }>,
 *   totalCents: number, vatCents: number, roundingCents: number, dueCents: number,
 *   tenderedCents: number, changeCents: number,
 *   business: string, branch: string,
 * }} SalePreview
 */

/** Cash only: the amount due for a basket, with the 5c rounding the server will apply. @param {number} totalCents */
export const cashDue = (totalCents) => amountDue(totalCents, true);

/**
 * @param {{
 *   items: Array<{ variantId: string, name: string, sku: string, unit: string,
 *                  unitPriceCents: number, rateBps: number, quantity: number }>,
 *   tenderedCents: number,
 *   snapshotId: string,
 *   businessId: string,
 *   businessName: string,
 *   branch: { id: string, name: string },
 *   deviceId: string,
 *   localSeq: number,
 *   now: number,
 *   newId?: () => string,
 * }} input
 * @returns {Omit<import('./offline-queue.js').QueueRecord, 'status' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'result' | 'syncedAt'>}
 */
export function buildOfflineSale(input) {
  if (input.items.length === 0) throw new Error('Add at least one item to the sale.');
  const priced = priceCart({
    lines: input.items.map((item) => ({
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      rateBps: item.rateBps,
    })),
    discount: null,
  });
  const { roundingCents, dueCents } = cashDue(priced.totalCents);
  if (input.tenderedCents < dueCents) {
    throw new Error('The cash handed over is less than the amount due.');
  }
  const newId = input.newId ?? (() => crypto.randomUUID().replaceAll('-', ''));
  const shortDevice = input.deviceId.replace(/^dev_/, '').slice(0, 4).toUpperCase();
  const localRef = `OFF-${shortDevice}-${String(input.localSeq).padStart(4, '0')}`;

  return {
    localId: newId(),
    localRef,
    idempotencyKey: `off_${newId()}`,
    businessId: input.businessId,
    branchId: input.branch.id,
    snapshotId: input.snapshotId,
    deviceId: input.deviceId,
    soldAt: new Date(input.now).toISOString(),
    createdAt: input.now,
    items: input.items.map((item) => ({ variantId: item.variantId, quantity: item.quantity })),
    cashTenderedCents: input.tenderedCents,
    preview: {
      lines: input.items.map((item, i) => {
        const line = /** @type {NonNullable<typeof priced.lines[number]>} */ (priced.lines[i]);
        return {
          description: item.name,
          sku: item.sku,
          unit: item.unit,
          quantity: item.quantity,
          unitPriceCents: item.unitPriceCents,
          totalCents: line.totalCents,
          vatCents: line.vatCents,
          rateBps: item.rateBps,
        };
      }),
      totalCents: priced.totalCents,
      vatCents: priced.vatCents,
      roundingCents,
      dueCents,
      tenderedCents: input.tenderedCents,
      changeCents: input.tenderedCents - dueCents,
      business: input.businessName,
      branch: input.branch.name,
    },
  };
}
