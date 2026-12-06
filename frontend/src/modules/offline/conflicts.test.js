import { describe, expect, it } from 'vitest';
import { describeConflict } from './conflicts.js';

const text = (c) => {
  const d = describeConflict(c);
  return `${d.title} | ${d.detail}`.replace(/\u00a0/g, ' ');
};

describe('describeConflict', () => {
  it('says what the customer paid when a price changed', () => {
    const out = text({
      kind: 'price_changed',
      description: 'Tea',
      soldCents: 5000,
      currentCents: 6000,
    });
    expect(out).toContain('Price changed: Tea');
    expect(out).toContain('Sold at R 50,00');
    expect(out).toContain('now is R 60,00');
    expect(out).toContain('customer paid R 50,00');
  });

  it('shows both VAT rates', () => {
    const out = text({ kind: 'rate_changed', description: 'Tea', soldBps: 1500, currentBps: 1600 });
    expect(out).toContain('15%');
    expect(out).toContain('16%');
  });

  it('explains an item that stopped being sold and stock that needs a recount', () => {
    expect(text({ kind: 'no_longer_for_sale', description: 'Tea' })).toContain(
      'the customer has it',
    );
    const stock = text({ kind: 'stock_recount', description: 'Tea', quantityAfter: -10 });
    expect(stock).toContain('Stock needs a recount: Tea');
    expect(stock).toContain('-10');
    expect(stock).toContain('Another till');
  });

  it('falls back to the description for a kind it does not know', () => {
    expect(describeConflict({ kind: 'something_new', description: 'Hmm' })).toEqual({
      title: 'Hmm',
      detail: '',
    });
  });
});
