/**
 * What the till shows for a basket BEFORE it is rung up.
 *
 * This is a preview only. The database prices every sale itself when it is
 * completed (create_sale) and the receipt shows ITS numbers, never these. The
 * two use the same rules, written down here and checked against each other by
 * tests/fixtures/pricing-vectors.json, so the total a cashier sees is the total
 * the customer pays.
 *
 * Rules (all amounts are whole cents, VAT-inclusive, rounded half up):
 *   gross      = price x quantity
 *   line total = gross - line discount - the line's share of the sale discount
 *   VAT        = the VAT contained in the line total: total x rate / (10000 + rate)
 *   sale total = the sum of the line totals
 *
 * Integer (BigInt) arithmetic is used throughout so there is no floating-point
 * drift, even for amounts near the largest allowed price.
 */

/** @typedef {{ type: 'percent' | 'amount', value: number }} Discount */
/**
 * @typedef {{
 *   unitPriceCents: number,
 *   quantity: number,
 *   rateBps: number,
 *   discount?: Discount | null,
 * }} CartLine
 */
/** @typedef {{ grossCents: number, discountCents: number, totalCents: number, vatCents: number }} PricedLine */
/**
 * @typedef {{
 *   lines: PricedLine[],
 *   subtotalCents: number,
 *   discountCents: number,
 *   totalCents: number,
 *   vatCents: number,
 * }} PricedCart
 */

/** round half up of numerator / denominator, for non-negative integers. */
const divRound = (/** @type {bigint} */ numerator, /** @type {bigint} */ denominator) =>
  (2n * numerator + denominator) / (2n * denominator);

/** The VAT inside a VAT-inclusive amount. */
function vatPortion(/** @type {bigint} */ inclusive, /** @type {bigint} */ rateBps) {
  return divRound(inclusive * rateBps, 10000n + rateBps);
}

/** Quantities have at most three decimals; work in thousandths. */
function toMilli(/** @type {number} */ quantity) {
  const milli = Math.round(quantity * 1000);
  if (!Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1000 - milli) > 1e-6) {
    throw new RangeError(`Invalid quantity ${quantity}`);
  }
  return BigInt(milli);
}

/**
 * The amount a discount takes off `base` cents.
 *
 * @param {Discount} discount
 * @param {bigint} base
 */
function discountOf(discount, base) {
  if (discount.type === 'percent') {
    const bps = BigInt(Math.round(discount.value * 100));
    return divRound(base * bps, 10000n);
  }
  if (!Number.isInteger(discount.value) || discount.value < 0) {
    throw new RangeError(`Invalid discount amount ${discount.value}`);
  }
  return BigInt(discount.value);
}

/**
 * @param {{ lines: CartLine[], discount?: Discount | null }} cart
 * @returns {PricedCart}
 */
export function priceCart({ lines, discount }) {
  const grossList = lines.map((line) => {
    const milli = toMilli(line.quantity);
    return (BigInt(line.unitPriceCents) * milli + 500n) / 1000n;
  });
  const lineDiscounts = lines.map((line, i) => {
    const gross = /** @type {bigint} */ (grossList[i]);
    if (!line.discount) return 0n;
    const amount = discountOf(line.discount, gross);
    if (amount > gross) throw new RangeError('A discount cannot be more than the price');
    return amount;
  });
  const nets = grossList.map((gross, i) => gross - /** @type {bigint} */ (lineDiscounts[i]));
  const netSum = nets.reduce((sum, net) => sum + net, 0n);

  // A whole-sale discount is shared across the lines in proportion to what each
  // costs after its own discount. Leftover cents go to the largest remainders,
  // earliest line first on a tie, so the parts add up exactly.
  const saleDiscount = discount ? discountOf(discount, netSum) : 0n;
  if (saleDiscount > netSum) throw new RangeError('A discount cannot be more than the total');
  const shares = nets.map(() => 0n);
  if (saleDiscount > 0n && netSum > 0n) {
    const fractions = nets.map((net, i) => {
      const product = saleDiscount * net;
      shares[i] = product / netSum;
      return product % netSum;
    });
    let left = saleDiscount - shares.reduce((sum, share) => sum + share, 0n);
    while (left > 0n) {
      let pick = -1;
      let best = -1n;
      for (let i = 0; i < nets.length; i++) {
        if (
          /** @type {bigint} */ (fractions[i]) > best &&
          /** @type {bigint} */ (shares[i]) < /** @type {bigint} */ (nets[i])
        ) {
          best = /** @type {bigint} */ (fractions[i]);
          pick = i;
        }
      }
      if (pick === -1) break;
      shares[pick] = /** @type {bigint} */ (shares[pick]) + 1n;
      fractions[pick] = -1n;
      left -= 1n;
    }
  }

  let subtotal = 0n;
  let discountTotal = 0n;
  let total = 0n;
  let vatTotal = 0n;
  /** @type {PricedLine[]} */
  const priced = lines.map((line, i) => {
    const gross = /** @type {bigint} */ (grossList[i]);
    const lineDiscount =
      /** @type {bigint} */ (lineDiscounts[i]) + /** @type {bigint} */ (shares[i]);
    const lineTotal = gross - lineDiscount;
    const vat = vatPortion(lineTotal, BigInt(line.rateBps));
    subtotal += gross;
    discountTotal += lineDiscount;
    total += lineTotal;
    vatTotal += vat;
    return {
      grossCents: Number(gross),
      discountCents: Number(lineDiscount),
      totalCents: Number(lineTotal),
      vatCents: Number(vat),
    };
  });

  return {
    lines: priced,
    subtotalCents: Number(subtotal),
    discountCents: Number(discountTotal),
    totalCents: Number(total),
    vatCents: Number(vatTotal),
  };
}

/**
 * Cash is rounded to the nearest 5 cents when the whole sale is paid in cash
 * (1 and 2 cents round down, 3 and 4 round up). Returns the adjustment, which
 * can be negative; the amount due is the total plus this.
 *
 * @param {number} totalCents
 */
export function cashRounding(totalCents) {
  const total = BigInt(totalCents);
  return Number(((total + 2n) / 5n) * 5n - total);
}

/**
 * What the customer owes for a given way of paying.
 *
 * @param {number} totalCents
 * @param {boolean} paidEntirelyInCash false as soon as any card is involved
 */
export function amountDue(totalCents, paidEntirelyInCash) {
  const rounding = paidEntirelyInCash ? cashRounding(totalCents) : 0;
  return { roundingCents: rounding, dueCents: totalCents + rounding };
}
