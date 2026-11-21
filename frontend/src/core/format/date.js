const formatters = new Map();

/**
 * Formats a date for display in South African style, e.g. "27 Nov 2026".
 *
 * @param {string | number | Date} value ISO string, timestamp or Date
 * @param {{ locale?: string, withTime?: boolean }} [options]
 */
export function formatDate(value, { locale = 'en-ZA', withTime = false } = {}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const key = `${locale}|${withTime}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    });
    formatters.set(key, formatter);
  }
  return formatter.format(date);
}
