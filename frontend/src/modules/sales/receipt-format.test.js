import { describe, expect, it } from 'vitest';
import {
  ABRIDGED_INVOICE_LIMIT_CENTS,
  buildReceipt,
  describeVatRate,
  formatReceiptTime,
  receiptTitle,
} from './receipt-format.js';

/** @returns {import('../../core/api/resources.js').SaleDetail} */
function sale(overrides = {}) {
  return {
    id: 's1',
    invoiceNumber: 'INV-000042',
    branch: { id: 'b1', name: 'Main' },
    cashierName: 'Thandi',
    createdAt: '2026-12-04T22:30:00Z', // 00:30 on 5 December in Johannesburg
    itemCount: 2,
    totalCents: 9998,
    amountDueCents: 10000,
    vatCents: 1304,
    receipt: {
      businessName: 'Corner Spaza',
      vatNumber: '4123456789',
      branchAddress: '12 Long Street',
      branchPhone: '021 555 0100',
      timezone: 'Africa/Johannesburg',
    },
    status: 'completed',
    subtotalCents: 9998,
    discountCents: 0,
    roundingCents: 2,
    changeCents: 0,
    discountReason: null,
    note: null,
    items: [
      {
        lineNo: 1,
        variantId: 'v1',
        description: 'Bread',
        sku: 'BRD',
        unit: 'each',
        quantity: 2,
        unitPriceCents: 4999,
        grossCents: 9998,
        discountCents: 0,
        totalCents: 9998,
        vatCents: 1304,
        vatRateBps: 1500,
        taxTreatment: 'standard',
        taxCategoryName: 'Standard',
      },
    ],
    payments: [
      { method: 'cash', amountCents: 10000, tenderedCents: 10000, changeCents: 0, reference: null },
    ],
    vatSummary: [
      {
        rateBps: 1500,
        treatment: 'standard',
        exclusiveCents: 8694,
        vatCents: 1304,
        inclusiveCents: 9998,
      },
    ],
    ...overrides,
  };
}

const text = (/** @type {string} */ value) => value.replace(/\s/g, ' ');

describe('receiptTitle', () => {
  it('is a tax invoice for a VAT-registered business, up to the abridged limit', () => {
    expect(receiptTitle(sale()).title).toBe('Tax invoice');
    expect(receiptTitle(sale({ totalCents: ABRIDGED_INVOICE_LIMIT_CENTS })).title).toBe(
      'Tax invoice',
    );
  });

  it('is a plain receipt when the business has no VAT number', () => {
    const noVat = sale({
      receipt: { ...sale().receipt, vatNumber: null },
    });
    expect(receiptTitle(noVat)).toEqual({ title: 'Receipt', note: null });
  });

  it('says it is not a full tax invoice above the limit, as no customer is recorded', () => {
    const big = receiptTitle(sale({ totalCents: ABRIDGED_INVOICE_LIMIT_CENTS + 1 }));
    expect(big.title).toBe('Sales receipt');
    expect(big.note).toMatch(/not a full tax invoice/);
  });
});

describe('formatReceiptTime', () => {
  it("shows the shop's local time, not the device's", () => {
    // 22:30 UTC is 00:30 the next day in Johannesburg.
    expect(text(formatReceiptTime('2026-12-04T22:30:00Z', 'Africa/Johannesburg'))).toMatch(
      /05 Dec 2026,? 00:30/,
    );
  });

  it('survives an unknown zone and a bad date', () => {
    expect(formatReceiptTime('2026-12-04T22:30:00Z', 'Not/AZone')).not.toBe('');
    expect(formatReceiptTime('nonsense', 'Africa/Johannesburg')).toBe('');
  });
});

describe('describeVatRate', () => {
  it.each([
    [1500, 'standard', '15%'],
    [0, 'zero_rated', '0%'],
    [0, 'exempt', 'Exempt'],
    [1550, 'standard', '15.50%'],
  ])('%s %s -> %s', (rate, treatment, expected) => {
    expect(describeVatRate(rate, /** @type {any} */ (treatment))).toBe(expected);
  });
});

describe('buildReceipt', () => {
  it('lays out the header, a line, the totals, VAT and the payment from the stored numbers', () => {
    const receipt = buildReceipt(sale());
    expect(receipt).toMatchObject({
      title: 'Tax invoice',
      business: 'Corner Spaza',
      vatNumber: '4123456789',
      address: '12 Long Street',
      phone: '021 555 0100',
      invoiceNumber: 'INV-000042',
      cashier: 'Thandi',
      change: null,
    });
    expect(receipt.lines).toHaveLength(1);
    expect(receipt.lines[0]).toMatchObject({ description: 'Bread', discount: null });
    // "2 x R49.99": more than one, so the working is shown.
    expect(text(receipt.lines[0]?.detail ?? '')).toMatch(/^2 x R\s?49[.,]99$/);
    expect(receipt.totals.map((t) => t.label)).toEqual([
      'Subtotal',
      'Total',
      'Cash rounding',
      'Amount due',
    ]);
    expect(receipt.vat).toHaveLength(1);
    expect(receipt.vat[0]?.rate).toBe('15%');
    expect(receipt.payments).toHaveLength(1);
    expect(receipt.payments[0]).toMatchObject({ label: 'Cash', reference: null });
  });

  it('shows a single item without the working, and omits rounding when there is none', () => {
    const one = sale({
      roundingCents: 0,
      amountDueCents: 9998,
      items: [{ ...sale().items[0], quantity: 1, unitPriceCents: 9998 }],
    });
    const receipt = buildReceipt(one);
    expect(receipt.lines[0]?.detail).toBeNull();
    expect(receipt.totals.map((t) => t.label)).toEqual(['Subtotal', 'Total']);
  });

  it('shows discounts on the line and for the sale, and the reason', () => {
    const discounted = sale({
      subtotalCents: 10000,
      discountCents: 1000,
      totalCents: 9000,
      amountDueCents: 9000,
      roundingCents: 0,
      discountReason: 'Loyal customer',
      items: [
        {
          ...sale().items[0],
          quantity: 1,
          unitPriceCents: 10000,
          grossCents: 10000,
          discountCents: 1000,
          totalCents: 9000,
        },
      ],
    });
    const receipt = buildReceipt(discounted);
    expect(receipt.lines[0]?.discount).toMatch(/-.*10[.,]00/);
    expect(receipt.totals.map((t) => t.label)).toContain('Discount');
    expect(receipt.discountReason).toBe('Loyal customer');
  });

  it('shows the card approval reference, the cash handed over, and change', () => {
    const split = sale({
      changeCents: 500,
      payments: [
        {
          method: 'card',
          amountCents: 2500,
          tenderedCents: null,
          changeCents: null,
          reference: 'AUTH-77',
        },
        {
          method: 'cash',
          amountCents: 7500,
          tenderedCents: 8000,
          changeCents: 500,
          reference: null,
        },
      ],
    });
    const receipt = buildReceipt(split);
    expect(receipt.payments[0]).toMatchObject({
      label: 'Card',
      reference: 'AUTH-77',
      tendered: null,
    });
    expect(receipt.payments[1]?.tendered).toMatch(/80[.,]00/);
    expect(receipt.change).toMatch(/5[.,]00/);
  });

  it('keeps zero-rated and exempt items on their own VAT rows', () => {
    const mixed = sale({
      vatSummary: [
        {
          rateBps: 1500,
          treatment: 'standard',
          exclusiveCents: 10000,
          vatCents: 1500,
          inclusiveCents: 11500,
        },
        {
          rateBps: 0,
          treatment: 'zero_rated',
          exclusiveCents: 6000,
          vatCents: 0,
          inclusiveCents: 6000,
        },
        { rateBps: 0, treatment: 'exempt', exclusiveCents: 500, vatCents: 0, inclusiveCents: 500 },
      ],
    });
    expect(buildReceipt(mixed).vat.map((v) => v.rate)).toEqual(['15%', '0%', 'Exempt']);
  });
});
