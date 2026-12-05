import { describe, expect, it } from 'vitest';
import { localDayEnd, localDayStart } from './local-day.js';

describe('local calendar days', () => {
  it('starts a Johannesburg day two hours before UTC midnight', () => {
    expect(localDayStart('2026-12-05', 'Africa/Johannesburg')).toBe('2026-12-04T22:00:00.000Z');
  });

  it('ends a day where the next one starts', () => {
    expect(localDayEnd('2026-12-05', 'Africa/Johannesburg')).toBe('2026-12-05T22:00:00.000Z');
  });

  it('puts a sale at 00:30 local time on the new day', () => {
    // 22:30 UTC on the 4th is 00:30 on the 5th in Johannesburg.
    const sale = Date.parse('2026-12-04T22:30:00Z');
    expect(sale).toBeGreaterThanOrEqual(
      Date.parse(localDayStart('2026-12-05', 'Africa/Johannesburg')),
    );
    expect(sale).toBeLessThan(Date.parse(localDayEnd('2026-12-05', 'Africa/Johannesburg')));
  });

  it('copes with a zone behind UTC', () => {
    expect(localDayStart('2026-12-05', 'America/New_York')).toBe('2026-12-05T05:00:00.000Z');
  });

  it('follows daylight saving: a 23-hour day in spring', () => {
    // New York clocks go forward on 8 March 2026.
    const start = Date.parse(localDayStart('2026-03-08', 'America/New_York'));
    const end = Date.parse(localDayEnd('2026-03-08', 'America/New_York'));
    expect((end - start) / 3_600_000).toBe(23);
  });

  it('works across a month and year end', () => {
    expect(localDayEnd('2026-12-31', 'UTC')).toBe('2027-01-01T00:00:00.000Z');
  });
});
