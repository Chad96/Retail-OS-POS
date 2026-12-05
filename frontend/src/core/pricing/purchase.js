/**
 * A PREVIEW of what a purchase order comes to, so the editor can show a total
 * while someone types. The database works out the real line totals and order total
 * (save_purchase_order) with the same rule; the saved order always shows the
 * server's numbers.
 *
 * Costs are in cents and EXCLUDE VAT. A line is `round_half_up(unit cost x quantity)`,
 * computed with exact integers (quantities have up to 3 decimals, so they are worked
 * in thousandths), so nothing here depends on floating point.
 */

/** The most one line (or one order) can come to: the same cap the database applies. */
export const MAX_PURCHASE_CENTS = 9_999_999_999;

/** round_half_up(numerator / denominator) for non-negative integers. */
function divideRounded(/** @type {bigint} */ numerator, /** @type {bigint} */ denominator) {
  return (2n * numerator + denominator) / (2n * denominator);
}

/**
 * @param {number} unitCostCents
 * @param {number} quantity up to 3 decimals
 * @returns {number} the line total in cents
 */
export function purchaseLineTotal(unitCostCents, quantity) {
  if (!Number.isSafeInteger(unitCostCents) || unitCostCents < 0) {
    throw new RangeError('The unit cost must be a whole number of cents');
  }
  if (!(quantity > 0)) throw new RangeError('The quantity must be above zero');
  const milli = BigInt(Math.round(quantity * 1000));
  const total = divideRounded(BigInt(unitCostCents) * milli, 1000n);
  // Beyond the cap the server refuses the order, and the figure would no longer fit a
  // number exactly: say so instead of showing a wrong total.
  if (total > BigInt(MAX_PURCHASE_CENTS)) throw new RangeError('That line is too large');
  return Number(total);
}

/**
 * @param {Array<{ unitCostCents: number, quantity: number }>} lines
 * @returns {{ lines: number[], totalCents: number }}
 */
export function purchaseOrderTotal(lines) {
  const totals = lines.map((line) => purchaseLineTotal(line.unitCostCents, line.quantity));
  const totalCents = totals.reduce((sum, cents) => sum + cents, 0);
  if (totalCents > MAX_PURCHASE_CENTS) throw new RangeError('The order is too large');
  return { lines: totals, totalCents };
}

/**
 * Whether an order of this size will wait for approval, given the business's
 * threshold (an order ABOVE it does; 0 means every order does).
 *
 * @param {number} totalCents
 * @param {number} thresholdCents
 */
export const needsApproval = (totalCents, thresholdCents) => totalCents > thresholdCents;
