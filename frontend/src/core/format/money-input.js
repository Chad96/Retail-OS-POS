/**
 * Turns what a person TYPES into integer cents, and back.
 *
 * Mistakes here silently misprice products (R12.50 vs R1250), so the rule is:
 * accept clear amounts, and REFUSE anything ambiguous rather than guess.
 *
 * Accepted: "49.99", "49,99" (South African comma decimal), "R 49.99", "R49,99",
 *           "1 234.50", "1,234.50", "1.234,50", "12", "0.5", ".5".
 * Refused:  negatives, letters, more than 2 decimals ("1.234" / "12,500" are
 *           ambiguous between thousands and decimals), absurdly large amounts.
 *
 * @typedef {{ ok: true, cents: number } | { ok: false, message: string }} MoneyParseResult
 */

export const MAX_CENTS = 9_999_999_999;

const AMBIGUOUS =
  'That amount is unclear. Write R12 500 as 12500 and R12.50 as 12.50, with two digits for the cents.';

/**
 * @param {string} text
 * @returns {MoneyParseResult}
 */
export function parseMoney(text) {
  // Spaces (including the non-breaking space Intl uses) and a leading R / ZAR are noise.
  const cleaned = String(text)
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(/^(zar|r)/i, '');

  if (cleaned === '') {
    return { ok: false, message: 'Enter an amount, for example 49.99.' };
  }
  if (!/^[0-9.,]+$/.test(cleaned)) {
    return { ok: false, message: 'Use numbers only, for example 49.99.' };
  }

  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');
  const separatorIndex = Math.max(lastDot, lastComma);

  /** @type {string} */
  let integerDigits;
  let fractionDigits = '';

  if (separatorIndex === -1) {
    integerDigits = cleaned;
  } else {
    const separator = cleaned[separatorIndex] ?? '.';
    const other = separator === '.' ? ',' : '.';
    const before = cleaned.slice(0, separatorIndex);
    const after = cleaned.slice(separatorIndex + 1);

    if (before.includes(separator)) {
      // "1.234.567": the separator repeats, so it can only be a thousands separator.
      if (!isThousandsGrouped(cleaned.split(separator)) || cleaned.includes(other)) {
        return { ok: false, message: AMBIGUOUS };
      }
      integerDigits = cleaned.split(separator).join('');
    } else if (after.length === 3 && !before.includes(other)) {
      // "1.234" / "12,500": thousands or decimals? Do not guess.
      return { ok: false, message: AMBIGUOUS };
    } else {
      // The last separator is the decimal point; anything before it is grouping.
      const groups = before.split(other);
      if (before.includes(other) && !isThousandsGrouped(groups)) {
        return { ok: false, message: AMBIGUOUS };
      }
      integerDigits = groups.join('');
      fractionDigits = after;
    }
  }

  if (fractionDigits.length > 2) {
    return { ok: false, message: 'Use at most two digits for the cents, for example 49.99.' };
  }
  if (!/^\d*$/.test(integerDigits) || !/^\d*$/.test(fractionDigits)) {
    return { ok: false, message: AMBIGUOUS };
  }
  if (integerDigits === '' && fractionDigits === '') {
    return { ok: false, message: 'Enter an amount, for example 49.99.' };
  }

  const rands = integerDigits === '' ? 0 : Number(integerDigits);
  const cents = rands * 100 + Number(fractionDigits.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) {
    return { ok: false, message: 'That amount is too large.' };
  }
  return { ok: true, cents };
}

/** First group 1-3 digits, every later group exactly 3: "1","234","567". */
function isThousandsGrouped(groups) {
  const [first, ...rest] = groups;
  return (
    /^\d{1,3}$/.test(first ?? '') && rest.every((group) => /^\d{3}$/.test(group)) && rest.length > 0
  );
}

/**
 * Cents as the plain decimal text shown in an input: 4999 -> "49.99".
 * (Display with currency symbol and grouping is formatMoney in money.js.)
 *
 * @param {number} cents
 */
export function formatCentsForInput(cents) {
  if (!Number.isInteger(cents) || cents < 0) {
    throw new TypeError(`Expected non-negative integer cents, received ${cents}`);
  }
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}
