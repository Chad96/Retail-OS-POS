import { z } from 'zod';
import { quantity } from '../sales/sales.schema.js';

/**
 * Purchase orders: what the business means to buy. The browser says WHICH items,
 * how many and the agreed unit cost (excluding VAT); line totals, the order total
 * and the PO number are worked out by the database. Unknown fields are rejected, so
 * a tampered request fails loudly instead of being half obeyed.
 */

const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

const cents = z.number().int().min(0).max(9_999_999_999);

const lines = z
  .array(
    z
      .object({
        variantId: z.uuid(),
        quantity,
        /** What was agreed per unit, in cents, EXCLUDING VAT. */
        unitCostCents: cents,
      })
      .strict(),
  )
  .min(1)
  .max(100)
  .refine(
    (items) => new Set(items.map((i) => i.variantId)).size === items.length,
    'The same item is on the order twice. Change its quantity instead.',
  );

const details = {
  supplierId: z.uuid(),
  /** Where the goods are to be delivered. */
  branchId: z.uuid(),
  expectedDate: calendarDay.nullable().optional(),
  supplierReference: z.string().trim().min(1).max(60).nullable().optional(),
  note: z.string().trim().min(1).max(1000).nullable().optional(),
  lines,
};

export const createPurchaseOrderBody = z.object(details).strict();

/** Editing a draft needs the version that was read, so nobody overwrites someone else's change. */
export const updatePurchaseOrderBody = z
  .object({ ...details, version: z.number().int().min(1) })
  .strict();

export const submitPurchaseOrderBody = z.object({ version: z.number().int().min(1) }).strict();
export const declinePurchaseOrderBody = z
  .object({ reason: z.string().trim().min(1, 'Say why you are declining it').max(200) })
  .strict();
export const cancelPurchaseOrderBody = z
  .object({ reason: z.string().trim().min(1).max(200).optional() })
  .strict();
export const closePurchaseOrderBody = z
  .object({ reason: z.string().trim().min(1, 'Say why the rest is not coming').max(200) })
  .strict();
export const purchasingSettingsBody = z.object({ approvalThresholdCents: cents }).strict();

export const listPurchaseOrdersQuery = z
  .object({
    branchId: z.uuid(),
    status: z
      .enum([
        'draft',
        'submitted',
        'approved',
        'partially_received',
        'received',
        'closed',
        'cancelled',
      ])
      .optional(),
    supplierId: z.uuid().optional(),
    /** Part of a PO number, for finding an order. */
    query: z.string().trim().max(40).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const purchaseOrderParams = z.object({ purchaseOrderId: z.uuid() }).strict();

export type CreatePurchaseOrderBody = z.infer<typeof createPurchaseOrderBody>;
export type UpdatePurchaseOrderBody = z.infer<typeof updatePurchaseOrderBody>;
export type ListPurchaseOrdersQuery = z.infer<typeof listPurchaseOrdersQuery>;

export type PurchaseOrderStatus =
  'draft' | 'submitted' | 'approved' | 'partially_received' | 'received' | 'closed' | 'cancelled';

export interface PurchaseOrderSummaryDto {
  id: string;
  /** Null while a draft: the number is taken when it is submitted. */
  poNumber: string | null;
  status: PurchaseOrderStatus;
  supplier: { id: string; name: string };
  branch: { id: string; name: string };
  expectedDate: string | null;
  totalCents: number;
  lineCount: number;
  createdByName: string | null;
  createdAt: string;
}

export interface PurchaseOrderListDto {
  items: PurchaseOrderSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PurchaseOrderLineDto {
  lineNo: number;
  variantId: string;
  description: string;
  sku: string;
  unit: string;
  quantity: number;
  unitCostCents: number;
  lineTotalCents: number;
  /** How much has been received so far, counting confirmed goods-received notes only. */
  receivedQuantity: number;
}

export interface PurchaseOrderDetailDto extends PurchaseOrderSummaryDto {
  version: number;
  supplierReference: string | null;
  note: string | null;
  lines: PurchaseOrderLineDto[];
  submittedByName: string | null;
  submittedAt: string | null;
  /** Whether the total was above the approval threshold when it was submitted. */
  approvalRequired: boolean | null;
  approvedByName: string | null;
  approvedAt: string | null;
  /** True when the approver also submitted it (allowed, but recorded). */
  approvedOwn: boolean | null;
  declinedByName: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** Set when a part-received order was closed because the rest will not arrive. */
  closedByName: string | null;
  closedAt: string | null;
  closeReason: string | null;
}

export interface PurchasingSettingsDto {
  /** A purchase order above this (excluding VAT) needs approval; 0 means every one does. */
  approvalThresholdCents: number;
}
