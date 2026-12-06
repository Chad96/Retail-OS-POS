import { describe, expect, it } from 'vitest';
import { CURRENT_PHASE, ROADMAP } from './roadmap.js';

describe('the dashboard build roadmap', () => {
  it('lists every phase of the master plan, in order, with none missing', () => {
    expect(ROADMAP.map((item) => item.phase)).toEqual(Array.from({ length: 12 }, (_, i) => i));
  });

  it('marks a phase that exists as the current one', () => {
    expect(ROADMAP.some((item) => item.phase === CURRENT_PHASE)).toBe(true);
  });

  it('gives every phase a title and a description of what it delivers', () => {
    for (const item of ROADMAP) {
      expect(item.title.trim()).not.toBe('');
      expect(item.detail.trim()).not.toBe('');
    }
  });

  it('shows phases 0-9 as built and hardware as up next', () => {
    // Phases 0-9 are complete (offline sync, with its manager review); phase 10 (hardware)
    // has not been started.
    expect(CURRENT_PHASE).toBe(10);
    expect(ROADMAP.find((i) => i.phase === 4)?.detail).toMatch(/refunds/);
    expect(ROADMAP.find((i) => i.phase === 5)?.detail).toMatch(/shifts/);
    expect(ROADMAP.find((i) => i.phase === 6)?.detail).toMatch(/receiving goods/);
    expect(ROADMAP.find((i) => i.phase === 7)?.detail).toMatch(/loyalty points and rewards/);
    expect(ROADMAP.find((i) => i.phase === 7)?.badge).toBeUndefined();
    expect(ROADMAP.find((i) => i.phase === 8)?.detail).toMatch(/register reconciliation/);
    expect(ROADMAP.find((i) => i.phase === 9)?.detail).toMatch(/manager review/);
    expect(ROADMAP.find((i) => i.phase === 9)?.badge).toBeUndefined();
    expect(ROADMAP.find((i) => i.phase === CURRENT_PHASE)?.badge).toBe('Up next');
  });

  it('only describes later phases as upcoming: nothing after the current phase claims to be built', () => {
    const later = ROADMAP.filter((item) => item.phase > CURRENT_PHASE);
    expect(later.length).toBeGreaterThan(0);
    for (const item of later) expect(item.badge).toBeUndefined();
  });
});
