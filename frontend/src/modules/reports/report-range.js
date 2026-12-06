/**
 * Date helpers for the reports. A "day" is a calendar day in the business's own time zone, so
 * a sale at 23:30 belongs to the day it happened in at the shop, wherever the browser is.
 */

const DAY_MS = 86_400_000;

/**
 * Today's date as `YYYY-MM-DD` in the given IANA time zone.
 *
 * @param {string} timeZone
 * @param {Date} [now]
 */
export function todayIn(timeZone, now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone });
}

/** @param {string} day `YYYY-MM-DD` @param {number} days */
export function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  return new Date(date.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday on or before a day (weeks start on Monday). @param {string} day */
function mondayOf(day) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((weekday + 6) % 7));
}

/** @param {string} day */
const firstOfMonth = (day) => `${day.slice(0, 8)}01`;

/**
 * @param {string} day
 * @returns {string} the last day of day's month
 */
function lastOfMonth(day) {
  const [year, month] = day.split('-').map(Number);
  return new Date(Date.UTC(/** @type {number} */ (year), /** @type {number} */ (month), 0))
    .toISOString()
    .slice(0, 10);
}

export const PRESETS = /** @type {const} */ ([
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'this-week', label: 'This week' },
  { value: 'last-7', label: 'Last 7 days' },
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'last-30', label: 'Last 30 days' },
  { value: 'custom', label: 'Choose dates' },
]);

/**
 * The first and last day of a named range, relative to `today`.
 *
 * @param {string} preset one of PRESETS (not 'custom')
 * @param {string} today `YYYY-MM-DD`
 * @returns {{ from: string, to: string }}
 */
export function presetRange(preset, today) {
  switch (preset) {
    case 'yesterday': {
      const day = addDays(today, -1);
      return { from: day, to: day };
    }
    case 'this-week':
      return { from: mondayOf(today), to: today };
    case 'last-7':
      return { from: addDays(today, -6), to: today };
    case 'this-month':
      return { from: firstOfMonth(today), to: today };
    case 'last-month': {
      const lastDay = addDays(firstOfMonth(today), -1);
      return { from: firstOfMonth(lastDay), to: lastOfMonth(lastDay) };
    }
    case 'last-30':
      return { from: addDays(today, -29), to: today };
    default:
      return { from: today, to: today };
  }
}

/** A margin in basis points as a percentage: 5400 -> "54,0%". @param {number | null} bps */
export function formatMargin(bps) {
  return bps === null
    ? '-'
    : `${(bps / 100).toLocaleString('en-ZA', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/**
 * The label for a bucket start: a day, "Week of ..." or a month.
 *
 * @param {string} start `YYYY-MM-DD`
 * @param {'day' | 'week' | 'month'} group
 */
export function bucketLabel(start, group) {
  const date = new Date(`${start}T00:00:00Z`);
  if (group === 'month') {
    return date.toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  const text = date.toLocaleDateString('en-ZA', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  return group === 'week' ? `Week of ${text}` : text;
}
