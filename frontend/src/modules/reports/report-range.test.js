import { describe, expect, it } from 'vitest';
import { addDays, bucketLabel, formatMargin, presetRange, todayIn } from './report-range.js';

describe('todayIn', () => {
  it('uses the shop’s calendar day, not the browser’s', () => {
    const lateInJohannesburg = new Date('2026-12-06T22:30:00Z'); // 00:30 on the 7th there
    expect(todayIn('Africa/Johannesburg', lateInJohannesburg)).toBe('2026-12-07');
    expect(todayIn('UTC', lateInJohannesburg)).toBe('2026-12-06');
  });
});

describe('addDays', () => {
  it('crosses month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });
});

describe('presetRange', () => {
  const today = '2026-12-09'; // a Wednesday
  it('knows the named ranges', () => {
    expect(presetRange('today', today)).toEqual({ from: today, to: today });
    expect(presetRange('yesterday', today)).toEqual({ from: '2026-12-08', to: '2026-12-08' });
    expect(presetRange('this-week', today)).toEqual({ from: '2026-12-07', to: today });
    expect(presetRange('last-7', today)).toEqual({ from: '2026-12-03', to: today });
    expect(presetRange('this-month', today)).toEqual({ from: '2026-12-01', to: today });
    expect(presetRange('last-30', today)).toEqual({ from: '2026-11-10', to: today });
  });

  it('starts the week on Monday, including when today is a Sunday or Monday', () => {
    expect(presetRange('this-week', '2026-12-13')).toEqual({
      from: '2026-12-07',
      to: '2026-12-13',
    });
    expect(presetRange('this-week', '2026-12-07')).toEqual({
      from: '2026-12-07',
      to: '2026-12-07',
    });
  });

  it('finds last month, across a year end and in a leap year', () => {
    expect(presetRange('last-month', '2026-12-09')).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(presetRange('last-month', '2027-01-15')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(presetRange('last-month', '2028-03-10')).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
  });
});

describe('formatMargin and bucketLabel', () => {
  it('shows a margin as a percentage, and a dash when there is none', () => {
    expect(formatMargin(5400)).toMatch(/^54,0\s?%$|^54,0%$/);
    expect(formatMargin(-1250)).toContain('12,5');
    expect(formatMargin(null)).toBe('-');
  });

  it('labels days, weeks and months', () => {
    expect(bucketLabel('2026-12-07', 'week')).toMatch(/^Week of /);
    expect(bucketLabel('2026-12-01', 'month')).toMatch(/2026/);
    expect(bucketLabel('2026-12-07', 'day')).not.toMatch(/Week/);
  });
});
