import { parseMoney } from './money-input.js';

/**
 * VAT rates are stored as whole basis points (1500 = 15%). These helpers
 * convert to and from what people type and read.
 */

/**
 * "15" -> 1500, "15.5" -> 1550, "15,25" -> 1525. At most two decimals, 0-100%.
 *
 * @param {string} text
 * @returns {{ ok: true, rateBps: number } | { ok: false, message: string }}
 */
export function parsePercentToBps(text) {
  const cleaned = String(text).replace(/%/g, '').trim();
  // "15.5" parsed as an amount gives 1550 "cents", i.e. 1550 basis points.
  const parsed = parseMoney(cleaned);
  if (!parsed.ok) {
    return { ok: false, message: 'Enter a rate such as 15 or 15.5.' };
  }
  if (parsed.cents > 10_000) {
    return { ok: false, message: 'A VAT rate cannot be more than 100%.' };
  }
  return { ok: true, rateBps: parsed.cents };
}

/**
 * 1500 -> "15%", 1550 -> "15.5%", 1525 -> "15.25%", 0 -> "0%".
 *
 * @param {number} rateBps
 */
export function formatBps(rateBps) {
  if (!Number.isInteger(rateBps) || rateBps < 0) {
    throw new TypeError(`Expected non-negative integer basis points, received ${rateBps}`);
  }
  const whole = Math.floor(rateBps / 100);
  const fraction = String(rateBps % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}%`;
}
