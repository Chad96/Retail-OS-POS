/**
 * A PREVIEW of what a refund comes to, so the till can say how much goes back
 * and how much of it a card can take. The server works out the real amounts
 * (create_refund) from what the customer actually paid; this uses the same
 * rules so the two agree, and the credit note always shows the server's numbers.
 *
 * Exact integer arithmetic with BigInt: price x quantity can be larger than a
 * double holds exactly.
 *
 *   A line refunded in parts is worked out CUMULATIVELY:
 *     amount so far = round_half_up(line total x quantity refunded so far / quantity sold)
 *   and this refund's share is the difference, so several partial refunds add up
 *   to exactly what was paid, and the last unit takes whatever is left.
 */

/** Quantities have up to 3 decimals; work in thousandths. */
const toMilli = (/** @type {number} */ quantity) => BigInt(Math.round(quantity * 1000));

/** round_half_up(numerator / denominator) for non-negative integers. */
function divideRounded(/** @type {bigint} */ numerator, /** @type {bigint} */ denominator) {
  return (2n * numerator + denominator) / (2n * denominator);
}

/** The VAT inside a VAT-inclusive amount (basis points), half up, as the database does. */
function vatPortion(/** @type {bigint} */ inclusive, /** @type {number} */ rateBps) {
  const rate = BigInt(rateBps);
  return (2n * inclusive * rate + (10_000n + rate)) / (2n * (10_000n + rate));
}

/**
 * @param {Array<{
 *   totalCents: number,
 *   vatCents: number,
 *   vatRateBps: number,
 *   quantity: number,
 *   refundedQuantity: number,
 *   refundQuantity: number,
 * }>} lines  `refundQuantity` is how much to refund now.
 * @returns {{ lines: Array<{ totalCents: number, vatCents: number }>, totalCents: number, vatCents: number }}
 */
export function previewRefund(lines) {
  let total = 0n;
  let vat = 0n;
  const out = lines.map((line) => {
    if (!(line.refundQuantity > 0)) return { totalCents: 0, vatCents: 0 };
    const sold = toMilli(line.quantity);
    const before = toMilli(line.refundedQuantity);
    const after = before + toMilli(line.refundQuantity);
    if (after > sold) {
      throw new RangeError('Cannot refund more than was sold');
    }
    const lineTotal = BigInt(line.totalCents);
    const lineVat = BigInt(line.vatCents);
    const cumBefore = divideRounded(lineTotal * before, sold);
    const cumAfter = divideRounded(lineTotal * after, sold);
    const vatBefore = min(vatPortion(cumBefore, line.vatRateBps), lineVat);
    const vatAfter = min(vatPortion(cumAfter, line.vatRateBps), lineVat);
    const amount = cumAfter - cumBefore;
    const vatShare = vatAfter - vatBefore;
    total += amount;
    vat += vatShare;
    return { totalCents: Number(amount), vatCents: Number(vatShare) };
  });
  return { lines: out, totalCents: Number(total), vatCents: Number(vat) };
}

function min(/** @type {bigint} */ a, /** @type {bigint} */ b) {
  return a < b ? a : b;
}

/**
 * What goes back when the whole refund is paid in cash: rounded to the nearest
 * 5 cents (1 and 2 round down, 3 and 4 round up), as a cash sale is.
 *
 * @param {number} totalCents
 */
export function cashRefundRounding(totalCents) {
  return Math.floor((totalCents + 2) / 5) * 5 - totalCents;
}

/**
 * How a refund will be paid out: card first, cash for the rest.
 *
 * @param {{ totalCents: number, cardCents: number }} input
 * @returns {{ roundingCents: number, paidOutCents: number, cashCents: number, error: string | null }}
 */
export function planPayout({ totalCents, cardCents }) {
  // Cash is rounded only when no card is involved.
  const roundingCents = cardCents === 0 ? cashRefundRounding(totalCents) : 0;
  const paidOutCents = totalCents + roundingCents;
  if (cardCents > paidOutCents) {
    return {
      roundingCents,
      paidOutCents,
      cashCents: 0,
      error: 'The card amount is more than is being refunded.',
    };
  }
  return { roundingCents, paidOutCents, cashCents: paidOutCents - cardCents, error: null };
}
