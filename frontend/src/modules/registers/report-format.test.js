import { describe, expect, it } from 'vitest';
import { buildShiftReport, canPrintReport, describeDifference } from './report-format.js';

/** @returns {import('../../core/api/resources.js').ShiftDetail} */
function shift(overrides = {}) {
  return {
    id: 's1',
    register: { id: 'r1', name: 'Till 1' },
    branch: { id: 'b1', name: 'Main' },
    openedByName: 'Thandi',
    openedAt: '2026-12-05T06:00:00Z',
    status: 'closed',
    openingFloatCents: 10000,
    closedByName: 'Thandi',
    closedAt: '2026-12-05T15:30:00Z',
    countedCents: 12500,
    expectedCents: 12500,
    varianceCents: 0,
    reviewRequired: false,
    reviewedByName: null,
    reviewedAt: null,
    reviewNote: null,
    varianceReason: null,
    closingNote: null,
    totals: {
      saleCount: 3,
      salesTotalCents: 12999,
      refundCount: 0,
      cashSalesCents: 8000,
      cardSalesCents: 5000,
      refundsPaidOutCents: 0,
      cashRefundsCents: 0,
      cardRefundsCents: 0,
      cashInCents: 2000,
      cashOutCents: 4500,
      expectedCashCents: 12500,
    },
    movements: [
      {
        id: 'm1',
        kind: 'cash_in',
        amountCents: 2000,
        reason: 'Float top-up',
        recordedByName: 'Thandi',
        approvedByName: null,
        createdAt: '2026-12-05T08:00:00Z',
      },
      {
        id: 'm2',
        kind: 'payout',
        amountCents: 1500,
        reason: 'Paid the driver',
        recordedByName: 'Thandi',
        approvedByName: null,
        createdAt: '2026-12-05T09:00:00Z',
      },
    ],
    header: {
      businessName: 'Corner Spaza',
      vatNumber: '4123456789',
      branchAddress: '12 Long Street',
      branchPhone: '021 555 0100',
      timezone: 'Africa/Johannesburg',
    },
    ...overrides,
  };
}

const text = (/** @type {string} */ v) => v.replace(/\s/g, ' ');
const labels = (/** @type {ReturnType<typeof buildShiftReport>} */ r) =>
  r.lines.map((l) => l.label);

describe('describeDifference', () => {
  it.each([
    [0, 'Exactly right'],
    [-500, /R\s?5,00 short/],
    [300, /R\s?3,00 over/],
  ])('%s', (cents, expected) => {
    const result = text(describeDifference(/** @type {number} */ (cents)));
    if (typeof expected === 'string') expect(result).toBe(expected);
    else expect(result).toMatch(expected);
  });
});

describe('buildShiftReport', () => {
  it('reads as a sum down to what should be in the drawer, then the count and difference', () => {
    const report = buildShiftReport(shift());
    expect(report.title).toBe('End-of-day report');
    expect(labels(report)).toEqual([
      'Starting float',
      'Cash taken in sales',
      'Cash in',
      'Cash out and payouts',
      'Should be in the drawer',
      'Counted',
      'Difference',
    ]);
    // Money leaving the drawer is shown negative.
    expect(report.lines.find((l) => l.label === 'Cash out and payouts')?.value).toMatch(/-.*45,00/);
    expect(report.lines.find((l) => l.label === 'Difference')?.value).toBe('Exactly right');
    expect(report.register).toBe('Till 1');
    expect(report.sales).toMatch(/3 sales/);
  });

  it('shows the time at the shop, not on the device', () => {
    // 06:00 UTC is 08:00 in Johannesburg.
    expect(text(buildShiftReport(shift()).opened)).toMatch(/05 Dec 2026,? 08:00/);
  });

  it('lists each movement with who recorded it, signed by direction', () => {
    const { movements } = buildShiftReport(shift());
    expect(movements.map((m) => [m.label, m.reason])).toEqual([
      ['Cash in', 'Float top-up'],
      ['Paid out', 'Paid the driver'],
    ]);
    expect(movements[0]?.amount).not.toMatch(/-/);
    expect(movements[1]?.amount).toMatch(/-/);
  });

  it('shows refunds paid in cash, and card money only for reference', () => {
    const report = buildShiftReport(
      shift({
        totals: {
          ...shift().totals,
          refundCount: 2,
          cashRefundsCents: 6000,
          cardRefundsCents: 1000,
        },
      }),
    );
    expect(labels(report)).toContain('Cash paid back in refunds');
    expect(report.refunds).toBe('2 refunds');
    expect(report.cardSales).not.toBeNull();
    expect(report.cardRefunds).not.toBeNull();
  });

  it('carries the reason for a difference and the review status', () => {
    const flagged = buildShiftReport(
      shift({
        varianceCents: -4000,
        countedCents: 8500,
        varianceReason: 'Till was short',
        reviewRequired: true,
      }),
    );
    expect(flagged.reason).toBe('Till was short');
    expect(flagged.review).toBe('Needs a manager review');
    const reviewed = buildShiftReport(
      shift({
        reviewRequired: true,
        reviewedAt: '2026-12-06T07:00:00Z',
        reviewedByName: 'Sipho',
        reviewNote: 'Spoke to Thandi',
      }),
    );
    expect(reviewed.review).toBe('Reviewed by Sipho: Spoke to Thandi');
    expect(buildShiftReport(shift()).review).toBeNull();
  });

  it('leaves out the figures a cashier is not shown while the shift is open', () => {
    const blind = shift({
      status: 'open',
      closedAt: null,
      closedByName: null,
      countedCents: null,
      expectedCents: null,
      varianceCents: null,
      totals: {
        ...shift().totals,
        cashSalesCents: null,
        cardSalesCents: null,
        cashRefundsCents: null,
        cardRefundsCents: null,
        expectedCashCents: null,
      },
    });
    const report = buildShiftReport(blind);
    expect(report.title).toBe('Shift report (still open)');
    expect(labels(report)).not.toContain('Should be in the drawer');
    expect(labels(report)).not.toContain('Cash taken in sales');
    expect(report.cardSales).toBeNull();
    expect(canPrintReport(blind)).toBe(false);
  });

  it('can be printed once closed, or by someone who may see the cash figures', () => {
    expect(canPrintReport(shift())).toBe(true);
    expect(canPrintReport(shift({ status: 'open' }))).toBe(true); // a manager: expected is known
  });
});
