import { formatMoney } from '../../core/format/money.js';
import { formatQuantity } from '../../core/format/quantity.js';

/**
 * What a receipt says, worked out from a completed sale.
 *
 * This only ARRANGES the server's numbers for printing. It never prices,
 * discounts or taxes anything: every amount comes straight from the stored sale.
 *
 * TAX INVOICE WORDING (needs professional review before commercial use)
 *   A business with a VAT number may issue a tax invoice; one without may not,
 *   so it gets a plain receipt. SARS lets a supplier issue an ABRIDGED tax
 *   invoice when the total is no more than R5 000; above that a FULL tax
 *   invoice must also name the customer (name, address, VAT number), and
 *   RetailOS does not capture customers until Phase 7. So above the limit we
 *   say plainly that this is not a full tax invoice instead of pretending.
 *   The limit lives here, in one place, and is not a statutory rate: confirm
 *   it against current SARS guidance (spec section 11).
 */
export const ABRIDGED_INVOICE_LIMIT_CENTS = 500_000;

/** @typedef {'58mm' | '80mm'} PaperWidth */

/**
 * @param {import('../../core/api/resources.js').SaleDetail} sale
 * @returns {{ title: string, note: string | null }}
 */
export function receiptTitle(sale) {
  if (!sale.receipt.vatNumber) return { title: 'Receipt', note: null };
  if (sale.totalCents > ABRIDGED_INVOICE_LIMIT_CENTS) {
    return {
      title: 'Sales receipt',
      note: 'Customer details are not recorded, so this is not a full tax invoice.',
    };
  }
  return { title: 'Tax invoice', note: null };
}

/** The sale's own date and time, in the time zone of the shop (not of this device). */
export function formatReceiptTime(/** @type {string} */ iso, /** @type {string} */ timeZone) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-ZA', {
      timeZone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date);
  } catch {
    // An unknown zone name: fall back to the device's own time rather than fail.
    return new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' }).format(
      date,
    );
  }
}

/** "15%" for 1500 basis points, "0%" for zero-rated, "Exempt" for exempt items. */
export function describeVatRate(
  /** @type {number} */ rateBps,
  /** @type {'standard' | 'zero_rated' | 'exempt'} */ treatment,
) {
  if (treatment === 'exempt') return 'Exempt';
  const percent = rateBps / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

const METHOD_LABEL = { cash: 'Cash', card: 'Card' };

/**
 * What a credit note says. A refund of a tax invoice is a credit note: it
 * reduces the VAT on the invoice, so it carries its own number and refers back
 * to the invoice it adjusts. Only arranges the server's stored amounts.
 *
 * @param {import('../../core/api/resources.js').RefundDetail} note
 */
export function buildCreditNote(note) {
  const taxable = Boolean(note.receipt.vatNumber);
  return {
    title: taxable ? 'Credit note' : 'Refund receipt',
    isExchange: note.kind === 'exchange',
    business: note.receipt.businessName,
    vatNumber: note.receipt.vatNumber,
    address: note.receipt.branchAddress,
    phone: note.receipt.branchPhone,
    branch: note.branch.name,
    creditNumber: note.creditNumber,
    invoiceNumber: note.invoiceNumber,
    when: formatReceiptTime(note.createdAt, note.receipt.timezone),
    processedBy: note.processedByName,
    reason: note.reason,
    note: note.note,
    lines: note.items.map((item) => ({
      description: item.description,
      detail: `${formatQuantity(item.quantity)} x ${formatMoney(item.unitPriceCents)}`,
      returnedToStock: item.restocked,
      total: formatMoney(-item.totalCents),
    })),
    total: formatMoney(-note.totalCents),
    rounding: note.roundingCents !== 0 ? formatMoney(note.roundingCents) : null,
    paidOut: formatMoney(note.paidOutCents),
    vat: note.vatSummary.map((group) => ({
      rate: describeVatRate(group.rateBps, group.treatment),
      excluding: formatMoney(-group.exclusiveCents),
      vat: formatMoney(-group.vatCents),
      including: formatMoney(-group.inclusiveCents),
    })),
    vatTotal: formatMoney(-note.vatCents),
    payments: note.payments.map((payment) => ({
      label: METHOD_LABEL[payment.method],
      amount: formatMoney(payment.amountCents),
      reference: payment.method === 'card' && payment.reference ? payment.reference : null,
    })),
  };
}

/**
 * @param {import('../../core/api/resources.js').SaleDetail} sale
 */
export function buildReceipt(sale) {
  const { title, note } = receiptTitle(sale);

  const lines = sale.items.map((item) => ({
    description: item.description,
    sku: item.sku,
    /** Shown only when it adds something: more than one, or a weighed amount. */
    detail:
      item.quantity === 1
        ? null
        : `${formatQuantity(item.quantity)} x ${formatMoney(item.unitPriceCents)}`,
    discount: item.discountCents > 0 ? formatMoney(-item.discountCents) : null,
    total: formatMoney(item.totalCents),
  }));

  const totals = [
    { label: 'Subtotal', value: formatMoney(sale.subtotalCents), strong: false },
    ...(sale.discountCents > 0
      ? [{ label: 'Discount', value: formatMoney(-sale.discountCents), strong: false }]
      : []),
    { label: 'Total', value: formatMoney(sale.totalCents), strong: true },
    ...(sale.roundingCents !== 0
      ? [
          { label: 'Cash rounding', value: formatMoney(sale.roundingCents), strong: false },
          { label: 'Amount due', value: formatMoney(sale.amountDueCents), strong: true },
        ]
      : []),
  ];

  const vat = sale.vatSummary.map((group) => ({
    rate: describeVatRate(group.rateBps, group.treatment),
    excluding: formatMoney(group.exclusiveCents),
    vat: formatMoney(group.vatCents),
    including: formatMoney(group.inclusiveCents),
  }));

  const payments = sale.payments.map((payment) => ({
    label: METHOD_LABEL[payment.method],
    amount: formatMoney(payment.amountCents),
    /** The approval number the card machine showed, so a card payment can be traced. */
    reference: payment.method === 'card' && payment.reference ? payment.reference : null,
    tendered:
      payment.method === 'cash' && payment.tenderedCents !== null
        ? formatMoney(payment.tenderedCents)
        : null,
  }));

  return {
    title,
    note,
    business: sale.receipt.businessName,
    vatNumber: sale.receipt.vatNumber,
    address: sale.receipt.branchAddress,
    phone: sale.receipt.branchPhone,
    branch: sale.branch.name,
    invoiceNumber: sale.invoiceNumber,
    when: formatReceiptTime(sale.createdAt, sale.receipt.timezone),
    cashier: sale.cashierName,
    customer: sale.customer ? sale.customer.name : null,
    loyalty: sale.loyalty
      ? {
          earned: sale.loyalty.earned,
          redeemed: sale.loyalty.redeemed,
          rewardName: sale.loyalty.rewardName,
          balance: sale.loyalty.balance,
        }
      : null,
    lines,
    totals,
    vat,
    vatTotal: formatMoney(sale.vatCents),
    payments,
    change: sale.changeCents > 0 ? formatMoney(sale.changeCents) : null,
    discountReason: sale.discountReason,
  };
}
