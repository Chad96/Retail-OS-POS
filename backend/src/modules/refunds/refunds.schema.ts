import { z } from 'zod';
import { quantity } from '../sales/sales.schema.js';

/**
 * What the till sends to refund a sale: WHICH lines, HOW MANY, and how the
 * money goes back. It never names an amount: the database works out what each
 * line was worth from what the customer actually paid. Unknown fields are
 * rejected, so a tampered request fails loudly instead of being half obeyed.
 */

const payout = z.discriminatedUnion('method', [
  // The cash amount is never named: it is whatever the card refunds do not cover.
  z.object({ method: z.literal('cash') }).strict(),
  z
    .object({
      method: z.literal('card'),
      amountCents: z.number().int().min(1).max(9_999_999_999),
      /** The reference the card terminal shows for the refund. */
      reference: z.string().trim().min(1).max(100),
    })
    .strict(),
]);

export const createRefundBody = z
  .object({
    /** Where the goods came back and the money went out. */
    branchId: z.uuid(),
    /** Chosen by the till and sent unchanged on a retry, so nothing is paid out twice. */
    idempotencyKey: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Use 8-100 letters, numbers, - or _'),
    kind: z.enum(['refund', 'exchange']).default('refund'),
    reason: z.string().trim().min(1, 'Give a reason for the refund').max(200),
    note: z.string().trim().max(500).optional(),
    items: z
      .array(
        z
          .object({
            /** The line on the sale, as printed on its receipt. */
            lineNo: z.number().int().min(1).max(100),
            quantity,
            /** False for damaged goods that must not go back on the shelf. */
            restock: z.boolean().default(true),
          })
          .strict(),
      )
      .min(1)
      .max(100)
      .refine(
        (items) => new Set(items.map((i) => i.lineNo)).size === items.length,
        'The same line is on the refund twice. Change its quantity instead.',
      ),
    payments: z.array(payout).max(6),
  })
  .strict();

export const refundSaleParams = z.object({ saleId: z.uuid() }).strict();
export const refundParams = z.object({ refundId: z.uuid() }).strict();

export type CreateRefundBody = z.infer<typeof createRefundBody>;

export interface RefundResultDto {
  refundId: string;
  creditNumber: string;
  saleId: string;
  totalCents: number;
  vatCents: number;
  roundingCents: number;
  paidOutCents: number;
  /** True when this exact refund had already been recorded and nothing more was done. */
  replayed: boolean;
}

export interface RefundItemDto {
  lineNo: number;
  description: string;
  sku: string;
  unit: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  vatCents: number;
  vatRateBps: number;
  taxTreatment: 'standard' | 'zero_rated' | 'exempt';
  /** True when the items went back into stock. */
  restocked: boolean;
}

export interface RefundPaymentDto {
  method: 'cash' | 'card';
  amountCents: number;
  reference: string | null;
}

/** A credit note: everything needed to read it or print it. */
export interface RefundDetailDto {
  id: string;
  creditNumber: string;
  kind: 'refund' | 'exchange';
  saleId: string;
  /** The tax invoice this credit note adjusts. */
  invoiceNumber: string;
  branch: { id: string; name: string };
  processedByName: string | null;
  createdAt: string;
  reason: string;
  note: string | null;
  itemCount: number;
  totalCents: number;
  vatCents: number;
  roundingCents: number;
  paidOutCents: number;
  receipt: {
    businessName: string;
    vatNumber: string | null;
    branchAddress: string | null;
    branchPhone: string | null;
    timezone: string;
  };
  items: RefundItemDto[];
  payments: RefundPaymentDto[];
  vatSummary: Array<{
    rateBps: number;
    treatment: 'standard' | 'zero_rated' | 'exempt';
    exclusiveCents: number;
    vatCents: number;
    inclusiveCents: number;
  }>;
}
