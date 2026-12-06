import { z } from 'zod';

/**
 * What the till sends: WHAT is being sold and HOW it is paid. Prices, VAT and
 * totals are deliberately not accepted: the database works them all out, so
 * nothing the browser says can change what a sale costs. Unknown fields are
 * rejected, so a tampered request fails loudly instead of being half obeyed.
 */

export const quantity = z
  .number()
  .finite()
  .gt(0)
  .max(999_999)
  .refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, 'Use at most 3 decimals');

const wholeCents = (max: number) => z.number().int().min(0).max(max);

const discount = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('percent'),
      value: z
        .number()
        .gt(0)
        .max(100)
        .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Use at most 2 decimals'),
    })
    .strict(),
  z
    .object({ type: z.literal('amount'), value: z.number().int().min(1).max(9_999_999_999) })
    .strict(),
]);

const payment = z.discriminatedUnion('method', [
  z.object({ method: z.literal('cash'), tenderedCents: wholeCents(9_999_999_999) }).strict(),
  z
    .object({
      method: z.literal('card'),
      amountCents: z.number().int().min(1).max(9_999_999_999),
      /** The approval or slip number shown by the card terminal. */
      reference: z.string().trim().min(1).max(100),
    })
    .strict(),
]);

/** The lines of a sale (or of a parked basket): what, and how many. Never a price. */
export const saleItems = z
  .array(
    z
      .object({
        variantId: z.uuid(),
        quantity,
        discount: discount.optional(),
      })
      .strict(),
  )
  .min(1)
  .max(100)
  .refine(
    (items) => new Set(items.map((i) => i.variantId)).size === items.length,
    'The same item is on the sale twice. Change its quantity instead.',
  );

/** A discount on the whole sale, with the reason it was given. */
export const saleDiscount = discount.and(
  z.object({ reason: z.string().trim().max(200).optional() }),
);

export const createSaleBody = z
  .object({
    branchId: z.uuid(),
    /**
     * Chosen by the till for each sale and sent again unchanged if a request is
     * retried, so the same sale is never charged twice.
     */
    idempotencyKey: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Use 8-100 letters, numbers, - or _'),
    items: saleItems,
    discount: saleDiscount.optional(),
    payments: z.array(payment).max(6),
    note: z.string().trim().max(500).optional(),
    /** Optional: who the sale was for. A walk-in sale has no customer. */
    customerId: z.uuid().optional(),
    /**
     * A loyalty reward to redeem on this sale. The server works out the discount from the
     * reward; it cannot be combined with any other discount.
     */
    rewardId: z.uuid().optional(),
  })
  .strict()
  .superRefine((body, context) => {
    if (body.rewardId === undefined) return;
    if (body.customerId === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['rewardId'],
        message: 'Choose a customer to redeem a reward',
      });
    }
    if (body.discount !== undefined || body.items.some((item) => item.discount !== undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['rewardId'],
        message: 'A reward cannot be combined with another discount',
      });
    }
  });

/** A calendar day, `YYYY-MM-DD`, in the business's own time zone. */
const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

export const listSalesQuery = z
  .object({
    branchId: z.uuid(),
    /** Part of an invoice number, for finding a receipt. */
    query: z.string().trim().max(40).optional(),
    /** First and last day to include (inclusive), in the business's time zone. */
    from: calendarDay.optional(),
    to: calendarDay.optional(),
    /** Only sales rung up by this person. */
    cashierId: z.uuid().optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const saleParams = z.object({ saleId: z.uuid() }).strict();

export type CreateSaleBody = z.infer<typeof createSaleBody>;
export type ListSalesQuery = z.infer<typeof listSalesQuery>;

export interface SaleResultDto {
  saleId: string;
  invoiceNumber: string;
  totalCents: number;
  vatCents: number;
  roundingCents: number;
  amountDueCents: number;
  changeCents: number;
  /** Items that were sold beyond the counted stock; the count should be corrected. */
  negativeStock: Array<{ variantId: string; description: string; quantityAfter: number }>;
  /** True when this exact sale had already been recorded and nothing more was done. */
  replayed: boolean;
  /** Points earned and spent, when the customer is in the loyalty programme. */
  loyalty: { earned: number; redeemed: number; balance: number } | null;
}

export interface SaleSummaryDto {
  id: string;
  invoiceNumber: string;
  branch: { id: string; name: string };
  cashierName: string | null;
  createdAt: string;
  itemCount: number;
  totalCents: number;
  amountDueCents: number;
  vatCents: number;
  /** What has been refunded so far (VAT-inclusive cents); 0 when nothing has. */
  refundedCents: number;
}

export interface SaleListDto {
  items: SaleSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SaleItemDto {
  lineNo: number;
  variantId: string;
  description: string;
  sku: string;
  unit: string;
  quantity: number;
  unitPriceCents: number;
  grossCents: number;
  discountCents: number;
  totalCents: number;
  vatCents: number;
  vatRateBps: number;
  taxTreatment: 'standard' | 'zero_rated' | 'exempt';
  taxCategoryName: string;
  /** How much of this line has been refunded (so the refundable part is quantity minus this). */
  refundedQuantity: number;
}

export interface SalePaymentDto {
  method: 'cash' | 'card';
  amountCents: number;
  tenderedCents: number | null;
  changeCents: number | null;
  reference: string | null;
}

/** VAT grouped by rate, as a tax invoice shows it. Amounts are in cents. */
export interface VatSummaryLineDto {
  rateBps: number;
  treatment: 'standard' | 'zero_rated' | 'exempt';
  /** The part of the total that is not VAT. */
  exclusiveCents: number;
  vatCents: number;
  inclusiveCents: number;
}

/** Who sold it, for the header of a receipt. */
export interface ReceiptHeaderDto {
  businessName: string;
  vatNumber: string | null;
  branchAddress: string | null;
  branchPhone: string | null;
  /** IANA name, so the receipt shows the time where the sale happened. */
  timezone: string;
}

/** A refund (credit note) against a sale, in brief. */
export interface SaleRefundDto {
  id: string;
  creditNumber: string;
  kind: 'refund' | 'exchange';
  createdAt: string;
  totalCents: number;
  paidOutCents: number;
  reason: string;
  processedByName: string | null;
}

export interface SaleDetailDto extends SaleSummaryDto {
  /** Who the sale was for; null for a walk-in sale (or when the caller may not see customers). */
  customer: { id: string; name: string; anonymised: boolean } | null;
  /** Points this sale earned and spent; null when it had none. */
  loyalty: {
    earned: number;
    redeemed: number;
    rewardName: string | null;
    balance: number | null;
  } | null;
  receipt: ReceiptHeaderDto;
  refunds: SaleRefundDto[];
  /** Card money that can still go back to a card (paid by card, less card refunds so far). */
  refundableCardCents: number;
  status: 'completed';
  subtotalCents: number;
  discountCents: number;
  roundingCents: number;
  changeCents: number;
  discountReason: string | null;
  note: string | null;
  items: SaleItemDto[];
  payments: SalePaymentDto[];
  vatSummary: VatSummaryLineDto[];
}
