/**
 * Display formatting for money.
 *
 * Amounts are integer minor units (cents) everywhere in the app, matching the
 * server's representation (master spec §9). This module only *formats*; it
 * never performs pricing, discount or tax arithmetic — those are
 * authoritative on the server.
 */

const formatters = new Map();

/**
 * @param {number} minorUnits integer amount in cents
 * @param {{ currency?: string, locale?: string, minorUnitDigits?: number }} [options]
 */
export function formatMoney(minorUnits, options = {}) {
  if (!Number.isInteger(minorUnits)) {
    throw new TypeError(`formatMoney expects integer minor units, received ${minorUnits}`);
  }
  const currency = options.currency ?? 'ZAR';
  const locale = options.locale ?? 'en-ZA';
  const digits = options.minorUnitDigits ?? 2;

  const cacheKey = `${locale}|${currency}|${digits}`;
  let formatter = formatters.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formatters.set(cacheKey, formatter);
  }
  return formatter.format(minorUnits / 10 ** digits);
}
