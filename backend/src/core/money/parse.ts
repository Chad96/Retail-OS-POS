import { MAX_MONEY_CENTS } from './vat.js';

/**
 * Turns an amount written by a person (or a spreadsheet) into integer cents.
 *
 * The same rules as the screens (frontend/src/core/format/money-input.js): a
 * wrong price silently misprices a product, so anything ambiguous is refused
 * rather than guessed.
 *
 * Accepted: "49.99", "49,99", "R 49.99", "1 234.50", "1,234.50", "1.234,50", "12".
 * Refused:  negatives, letters, more than two decimals ("1.234" and "12,500" could
 *           be thousands or decimals), amounts above the maximum price.
 */
export type MoneyParseResult = { ok: true; cents: number } | { ok: false; message: string };

const AMBIGUOUS =
  'That amount is unclear. Write R12 500 as 12500 and R12.50 as 12.50, with two digits for the cents.';

export function parseMoneyText(text: string): MoneyParseResult {
  const cleaned = String(text)
    .replace(/\s+/g, '')
    .replace(/^(zar|r)/i, '');

  if (cleaned === '') return { ok: false, message: 'Enter an amount, for example 49.99.' };
  if (!/^[0-9.,]+$/.test(cleaned)) {
    return { ok: false, message: 'Use numbers only, for example 49.99.' };
  }

  const separatorIndex = Math.max(cleaned.lastIndexOf('.'), cleaned.lastIndexOf(','));
  let integerDigits: string;
  let fractionDigits = '';

  if (separatorIndex === -1) {
    integerDigits = cleaned;
  } else {
    const separator = cleaned[separatorIndex] ?? '.';
    const other = separator === '.' ? ',' : '.';
    const before = cleaned.slice(0, separatorIndex);
    const after = cleaned.slice(separatorIndex + 1);

    if (before.includes(separator)) {
      // "1.234.567": a repeated separator can only be a thousands separator.
      if (!isThousandsGrouped(cleaned.split(separator)) || cleaned.includes(other)) {
        return { ok: false, message: AMBIGUOUS };
      }
      integerDigits = cleaned.split(separator).join('');
    } else if (after.length === 3 && !before.includes(other)) {
      return { ok: false, message: AMBIGUOUS };
    } else {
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
  if (!Number.isSafeInteger(cents) || cents > MAX_MONEY_CENTS) {
    return { ok: false, message: 'That amount is too large.' };
  }
  return { ok: true, cents };
}

/** First group 1-3 digits, every later group exactly 3: "1", "234", "567". */
function isThousandsGrouped(groups: string[]): boolean {
  const [first, ...rest] = groups;
  return (
    /^\d{1,3}$/.test(first ?? '') && rest.length > 0 && rest.every((group) => /^\d{3}$/.test(group))
  );
}

/** 4999 -> "49.99": plain decimal text for a spreadsheet. */
export function centsToDecimal(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}
