import { z } from 'zod';
import { quantity } from '../sales/sales.schema.js';

/**
 * Goods-received notes: what actually arrived against a purchase order. The browser
 * says WHICH order line, how many arrived and the unit cost on the delivery
 * (excluding VAT); line totals, the note's total and its number are worked out by the
 * database, and stock only moves when the note is CONFIRMED. Unknown fields are
 * rejected, so a tampered request fails loudly instead of being half obeyed.
 */

const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

const details = {
  /** The reference on the supplier's invoice. The same invoice cannot be received twice. */
  supplierInvoiceRef: z.string().trim().min(1).max(60).nullable().optional(),
  /** What the invoice comes to INCLUDING VAT, for reference. */
  supplierInvoiceTotalCents: z.number().int().min(0).max(9_999_999_999).nullable().optional(),
  receivedOn: calendarDay.nullable().optional(),
  note: z.string().trim().min(1).max(500).nullable().optional(),
  lines: z
    .array(
      z
        .object({
          /** The line on the purchase order. */
          lineNo: z.number().int().min(1).max(100),
          quantity,
          /** The cost on this delivery, in cents EXCLUDING VAT; the order's cost if left out. */
          unitCostCents: z.number().int().min(0).max(9_999_999_999).optional(),
          /** Whether confirming sets the product's cost price to this unit cost. */
          updateCost: z.boolean().default(true),
        })
        .strict(),
    )
    .min(1)
    .max(100)
    .refine(
      (items) => new Set(items.map((i) => i.lineNo)).size === items.length,
      'The same line is on the note twice. Change its quantity instead.',
    ),
};

export const createReceiptBody = z.object(details).strict();
export const updateReceiptBody = z
  .object({ ...details, version: z.number().int().min(1) })
  .strict();
export const confirmReceiptBody = z.object({ version: z.number().int().min(1) }).strict();

export const listReceiptsQuery = z
  .object({
    branchId: z.uuid(),
    status: z.enum(['draft', 'confirmed', 'discarded']).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const orderReceiptsParams = z.object({ purchaseOrderId: z.uuid() }).strict();
export const receiptParams = z.object({ receiptId: z.uuid() }).strict();
export const variantParams = z.object({ variantId: z.uuid() }).strict();
export const historyQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export type CreateReceiptBody = z.infer<typeof createReceiptBody>;
export type UpdateReceiptBody = z.infer<typeof updateReceiptBody>;
export type ListReceiptsQuery = z.infer<typeof listReceiptsQuery>;
export type HistoryQuery = z.infer<typeof historyQuery>;

export type ReceiptStatus = 'draft' | 'confirmed' | 'discarded';

export interface ReceiptSummaryDto {
  id: string;
  /** Null while a draft: the number is taken when it is confirmed. */
  grnNumber: string | null;
  status: ReceiptStatus;
  purchaseOrder: { id: string; poNumber: string | null };
  supplier: { id: string; name: string };
  branch: { id: string; name: string };
  supplierInvoiceRef: string | null;
  receivedOn: string;
  totalCostCents: number;
  lineCount: number;
  createdByName: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface ReceiptListDto {
  items: ReceiptSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReceiptLineDto {
  lineNo: number;
  /** The line on the purchase order this received against. */
  orderLineNo: number;
  variantId: string;
  description: string;
  sku: string;
  unit: string;
  quantity: number;
  orderedQuantity: number;
  unitCostCents: number;
  lineTotalCents: number;
  updateCost: boolean;
}

export interface ReceiptDetailDto extends ReceiptSummaryDto {
  version: number;
  supplierInvoiceTotalCents: number | null;
  note: string | null;
  lines: ReceiptLineDto[];
  confirmedByName: string | null;
  discardedByName: string | null;
  discardedAt: string | null;
}

export interface ConfirmReceiptResultDto {
  goodsReceiptId: string;
  grnNumber: string;
  orderStatus: string;
  linesReceived: number;
  costsUpdated: number;
}

export interface CostHistoryItemDto {
  id: string;
  oldCostCents: number | null;
  newCostCents: number;
  /** initial: the first cost on record. manual: edited by hand or imported. purchase: a delivery. */
  source: 'initial' | 'manual' | 'purchase';
  goodsReceipt: { id: string; grnNumber: string | null } | null;
  changedByName: string | null;
  createdAt: string;
}

export interface CostHistoryDto {
  items: CostHistoryItemDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PurchaseHistoryItemDto {
  goodsReceiptId: string;
  grnNumber: string;
  receivedOn: string;
  supplier: { id: string; name: string };
  poNumber: string | null;
  quantity: number;
  unitCostCents: number;
}

export interface PurchaseHistoryDto {
  items: PurchaseHistoryItemDto[];
  total: number;
  page: number;
  pageSize: number;
}
