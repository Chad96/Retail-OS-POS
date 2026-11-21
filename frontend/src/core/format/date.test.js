import { describe, expect, it } from 'vitest';
import { formatDate } from './date.js';

const plain = (value) => value.replace(/\s/g, ' ');

describe('formatDate()', () => {
  it('formats in South African style', () => {
    expect(plain(formatDate('2026-11-27T10:15:00Z'))).toMatch(/^27 Nov(\.)? 2026$/);
  });

  it('accepts Dates and timestamps and can include the time', () => {
    expect(formatDate(new Date('2026-01-05T12:00:00Z'))).toContain('2026');
    expect(formatDate(Date.UTC(2026, 0, 5, 12))).toContain('2026');
    expect(formatDate('2026-01-05T12:00:00Z', { withTime: true })).toMatch(/\d{2}:\d{2}/);
  });

  it('returns an empty string for invalid input instead of "Invalid Date"', () => {
    expect(formatDate('not a date')).toBe('');
  });
});
