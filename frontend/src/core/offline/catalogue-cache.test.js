import { describe, expect, it, vi } from 'vitest';
import { describeAge, freshnessOf, refreshCatalogue, validateSnapshot } from './catalogue-cache.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const info = (agoMs) => ({ takenAt: new Date(NOW - agoMs).toISOString() });

const item = (extra = {}) => ({
  variantId: 'v1',
  productId: 'p1',
  name: 'Tea',
  variantName: '',
  sku: 'TEA',
  barcodes: ['600123'],
  unit: 'each',
  tracksStock: true,
  priceCents: 5000,
  taxCategory: 'Standard',
  taxTreatment: 'standard',
  rateBps: 1500,
  category: '',
  ...extra,
});
const snapshot = (extra = {}) => ({
  snapshotId: 's1',
  takenAt: new Date(NOW).toISOString(),
  contentHash: 'abc',
  businessId: 'biz-1',
  timezone: 'Africa/Johannesburg',
  rateAsOf: '2026-12-10',
  maxAgeDays: 7,
  itemCount: 1,
  items: [item()],
  ...extra,
});

describe('freshnessOf', () => {
  it('has nothing until a catalogue is downloaded', () => {
    expect(freshnessOf(null, 7, NOW)).toBe('none');
  });

  it('is fresh for the first 12 hours, then stale, then expired at the owner’s limit', () => {
    expect(freshnessOf(info(HOUR), 7, NOW)).toBe('fresh');
    expect(freshnessOf(info(11 * HOUR), 7, NOW)).toBe('fresh');
    expect(freshnessOf(info(12 * HOUR), 7, NOW)).toBe('stale');
    expect(freshnessOf(info(6 * DAY), 7, NOW)).toBe('stale');
    expect(freshnessOf(info(7 * DAY), 7, NOW)).toBe('expired');
    expect(freshnessOf(info(20 * DAY), 7, NOW)).toBe('expired');
  });

  it('follows a shorter limit, and never trusts a date it cannot read', () => {
    expect(freshnessOf(info(2 * DAY), 1, NOW)).toBe('expired');
    expect(freshnessOf({ takenAt: 'not a date' }, 7, NOW)).toBe('expired');
  });

  it('treats a clock that is slightly behind as brand new rather than negative', () => {
    expect(freshnessOf(info(-5 * 60_000), 7, NOW)).toBe('fresh');
  });
});

describe('describeAge', () => {
  it('says it in plain words', () => {
    expect(describeAge(info(10_000).takenAt, NOW)).toBe('just now');
    expect(describeAge(info(60_000).takenAt, NOW)).toBe('1 minute ago');
    expect(describeAge(info(5 * 60_000).takenAt, NOW)).toBe('5 minutes ago');
    expect(describeAge(info(3 * HOUR).takenAt, NOW)).toBe('3 hours ago');
    expect(describeAge(info(3 * DAY).takenAt, NOW)).toBe('3 days ago');
    expect(describeAge('nonsense', NOW)).toBe('at an unknown time');
  });
});

describe('validateSnapshot', () => {
  it('accepts a good snapshot for this business', () => {
    expect(validateSnapshot(snapshot(), 'biz-1').items).toHaveLength(1);
  });

  it('refuses another business’s catalogue', () => {
    expect(() => validateSnapshot(snapshot({ businessId: 'biz-2' }), 'biz-1')).toThrow(
      /different business/,
    );
  });

  it('refuses malformed data', () => {
    expect(() => validateSnapshot(null, 'biz-1')).toThrow();
    expect(() => validateSnapshot(snapshot({ items: 'x' }), 'biz-1')).toThrow();
    expect(() =>
      validateSnapshot(snapshot({ items: [item({ priceCents: 50.5 })] }), 'biz-1'),
    ).toThrow(/could not be read/);
    expect(() =>
      validateSnapshot(snapshot({ items: [item({ barcodes: null })] }), 'biz-1'),
    ).toThrow();
  });
});

describe('refreshCatalogue', () => {
  it('stores a valid snapshot', async () => {
    const store = { saveSnapshot: vi.fn(async () => ({ snapshotId: 's1' })) };
    const result = await refreshCatalogue({
      fetchSnapshot: async () => snapshot(),
      store,
      businessId: 'biz-1',
    });
    expect(store.saveSnapshot).toHaveBeenCalledOnce();
    expect(result).toEqual({ snapshotId: 's1' });
  });

  it('keeps what is on the device when the download fails or is wrong', async () => {
    const store = { saveSnapshot: vi.fn() };
    await expect(
      refreshCatalogue({
        fetchSnapshot: async () => {
          throw new Error('offline');
        },
        store,
        businessId: 'biz-1',
      }),
    ).rejects.toThrow('offline');
    await expect(
      refreshCatalogue({
        fetchSnapshot: async () => snapshot({ businessId: 'other' }),
        store,
        businessId: 'biz-1',
      }),
    ).rejects.toThrow(/different business/);
    expect(store.saveSnapshot).not.toHaveBeenCalled();
  });
});
