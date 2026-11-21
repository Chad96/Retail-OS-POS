/**
 * VAT arithmetic and rate lookup. Pure functions, exact integer maths.
 *
 * ROUNDING POLICY (documented, applied everywhere VAT is derived)
 *   Money is integer cents. Selling prices are VAT-INCLUSIVE. The VAT portion
 *   of a VAT-inclusive amount is:
 *
 *       vat = round_half_up( inclusive * rate / (1 + rate) )
 *
 *   computed on integers (rate in basis points, 1500 = 15%), so there is no
 *   floating point anywhere. "Half up" means an exact half-cent rounds up.
 *   The exclusive amount is always `inclusive - vat`, so the two parts always
 *   add back to the price exactly.
 *
 *   Phase 4 applies this per sale line (and must define how discounts and
 *   line totals combine); this module is the single place the formula lives.
 */

export const MAX_MONEY_CENTS = 9_999_999_999;
const BASIS_POINTS = 10_000;

function assertCents(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MONEY_CENTS) {
    throw new RangeError(
      `${label} must be a whole number of cents between 0 and ${MAX_MONEY_CENTS}`,
    );
  }
}

function assertRate(rateBps: number): void {
  if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > BASIS_POINTS) {
    throw new RangeError('rateBps must be a whole number of basis points between 0 and 10000');
  }
}

/** The VAT contained in a VAT-inclusive amount, in cents (round half up). */
export function vatPortionCents(inclusiveCents: number, rateBps: number): number {
  assertCents(inclusiveCents, 'inclusiveCents');
  assertRate(rateBps);
  const numerator = inclusiveCents * rateBps;
  const denominator = BASIS_POINTS + rateBps;
  // floor((2n + d) / 2d) === round-half-up(n / d), exact for our magnitudes
  // (max 2 * 9.99e9 * 1e4 ≈ 2e14, far below 2^53).
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

export interface VatBreakdown {
  inclusiveCents: number;
  exclusiveCents: number;
  vatCents: number;
  rateBps: number;
}

export function vatBreakdown(inclusiveCents: number, rateBps: number): VatBreakdown {
  const vatCents = vatPortionCents(inclusiveCents, rateBps);
  return { inclusiveCents, exclusiveCents: inclusiveCents - vatCents, vatCents, rateBps };
}

export interface DatedRate {
  rateBps: number;
  /** Calendar date, YYYY-MM-DD. */
  effectiveFrom: string;
}

/**
 * The rate in force on `date`: the one with the latest effectiveFrom on or
 * before that day. Returns null when no rate had started yet.
 */
export function rateOn<T extends DatedRate>(rates: readonly T[], date: string): T | null {
  let best: T | null = null;
  for (const rate of rates) {
    if (rate.effectiveFrom <= date && (best === null || rate.effectiveFrom > best.effectiveFrom)) {
      best = rate;
    }
  }
  return best;
}

/** Today's calendar date (YYYY-MM-DD) in a business's time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    // An unknown time zone name must not break pricing; fall back to UTC.
    return now.toISOString().slice(0, 10);
  }
}
