import { describe, expect, it } from 'vitest';
import { buildOfflineSale } from './offline-sale.js';

const tea = {
  variantId: 'v1',
  name: 'Rooibos Tea',
  sku: 'TEA',
  unit: 'each',
  unitPriceCents: 5000,
  rateBps: 1500,
  quantity: 2,
};
const base = {
  items: [tea],
  tenderedCents: 10000,
  snapshotId: 'snap-1',
  businessId: 'biz-1',
  businessName: 'Corner Shop',
  branch: { id: 'br-1', name: 'Main' },
  deviceId: 'dev_abcd1234ef',
  localSeq: 7,
  now: Date.parse('2026-12-10T10:00:00Z'),
  newId: (() => {
    let n = 0;
    return () => `id${++n}`.padEnd(32, '0');
  })(),
};

describe('buildOfflineSale', () => {
  it('works out the preview with the till’s own rules', () => {
    const sale = buildOfflineSale(base);
    expect(sale.preview).toMatchObject({
      totalCents: 10000,
      vatCents: 1304,
      roundingCents: 0,
      dueCents: 10000,
      tenderedCents: 10000,
      changeCents: 0,
      business: 'Corner Shop',
      branch: 'Main',
    });
    expect(sale.preview.lines[0]).toMatchObject({ description: 'Rooibos Tea', totalCents: 10000 });
  });

  it('rounds cash to 5 cents and gives the change', () => {
    const sale = buildOfflineSale({
      ...base,
      items: [{ ...tea, unitPriceCents: 1999, quantity: 1 }],
      tenderedCents: 5000,
    });
    expect(sale.preview).toMatchObject({
      totalCents: 1999,
      roundingCents: 1,
      dueCents: 2000,
      changeCents: 3000,
    });
  });

  it('sends only what was sold and how much cash, never a price', () => {
    const sale = buildOfflineSale(base);
    expect(sale.items).toEqual([{ variantId: 'v1', quantity: 2 }]);
    expect(sale.cashTenderedCents).toBe(10000);
    expect(JSON.stringify(sale.items)).not.toMatch(/price|vat|total/i);
  });

  it('gives it a local reference, a time, and a key made once and kept', () => {
    const sale = buildOfflineSale(base);
    expect(sale.localRef).toBe('OFF-ABCD-0007');
    expect(sale.localRef).toMatch(/^[A-Za-z0-9_-]{4,40}$/);
    expect(sale.idempotencyKey).toMatch(/^off_[A-Za-z0-9_-]+$/);
    expect(sale.idempotencyKey.length).toBeGreaterThanOrEqual(8);
    expect(sale.soldAt).toBe('2026-12-10T10:00:00.000Z');
    expect(sale.snapshotId).toBe('snap-1');
    expect(sale.businessId).toBe('biz-1');
  });

  it('refuses an empty sale and short cash', () => {
    expect(() => buildOfflineSale({ ...base, items: [] })).toThrow(/at least one item/);
    expect(() => buildOfflineSale({ ...base, tenderedCents: 9999 })).toThrow(/less than/);
  });
});
