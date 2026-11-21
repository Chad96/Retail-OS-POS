/**
 * Stock quantities: whole numbers or up to three decimals (kg, litres).
 *
 * People type "2", "2.5" or "2,5". A separator followed by exactly three
 * digits ("1,500") could mean one and a half or fifteen hundred, so it is
 * refused instead of guessed: a wrong stock count is hard to notice later.
 */

export const MAX_QUANTITY = 999_999_999;

/**
 * @param {string} text
 * @returns {{ ok: true, quantity: number } | { ok: false, message: string }}
 */
export function parseQuantity(text) {
  const cleaned = String(text).replace(/\s+/g, '');
  if (cleaned === '') {
    return { ok: false, message: 'Enter a quantity, for example 12 or 2.5.' };
  }
  if (!/^[0-9]+([.,][0-9]+)?$/.test(cleaned)) {
    return { ok: false, message: 'Use numbers only, for example 12 or 2.5.' };
  }
  const [whole = '', fraction = ''] = cleaned.split(/[.,]/);
  // A leading zero (0.125) cannot be a thousands group, so it is unambiguous.
  if (fraction.length === 3 && whole.length <= 3 && !whole.startsWith('0')) {
    return {
      ok: false,
      message: `"${cleaned}" could be read two ways. Type it without a separator (for example 1500) or with fewer decimals (for example 1.5).`,
    };
  }
  if (fraction.length > 3) {
    return { ok: false, message: 'Use at most 3 decimals.' };
  }
  const quantity = Number(`${whole}.${fraction || '0'}`);
  if (quantity > MAX_QUANTITY) {
    return { ok: false, message: 'That quantity is too large.' };
  }
  return { ok: true, quantity };
}

const formatter = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 3 });

/** 12 -> "12", 2.5 -> "2,5" (South African decimal comma), 1234.5 -> "1 234,5". */
export function formatQuantity(/** @type {number} */ quantity) {
  return formatter.format(quantity);
}

/** The value to put back into an input: 2.5 -> "2.5". */
export function quantityForInput(/** @type {number} */ quantity) {
  return String(quantity);
}
