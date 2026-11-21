import { z } from 'zod';

const quantity = z
  .number()
  .finite()
  .refine((n) => n >= 0 && n <= 999_999_999, 'That quantity is out of range')
  .refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, 'Use at most 3 decimals');

const note = z.string().trim().max(500);

export const createTransferBody = z
  .object({
    fromBranchId: z.uuid(),
    toBranchId: z.uuid(),
    note: note.optional(),
    items: z
      .array(
        z
          .object({
            variantId: z.uuid(),
            quantity: quantity.refine((n) => n > 0, 'Every quantity must be above zero'),
          })
          .strict(),
      )
      .min(1)
      .max(200)
      .refine(
        (items) => new Set(items.map((i) => i.variantId)).size === items.length,
        'The same item is listed twice',
      ),
  })
  .strict();

/** Only items that arrived short need listing; the rest are taken as received in full. */
export const receiveBody = z
  .object({
    items: z
      .array(z.object({ variantId: z.uuid(), quantity }).strict())
      .max(200)
      .refine(
        (items) => new Set(items.map((i) => i.variantId)).size === items.length,
        'The same item is listed twice',
      )
      .optional(),
  })
  .strict();

export const listTransfersQuery = z
  .object({
    branchId: z.uuid(),
    status: z.enum(['all', 'in_transit', 'received', 'cancelled']).default('all'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const transferParams = z.object({ transferId: z.uuid() }).strict();

export type CreateTransferBody = z.infer<typeof createTransferBody>;
export type ReceiveBody = z.infer<typeof receiveBody>;
export type ListTransfersQuery = z.infer<typeof listTransfersQuery>;

export interface BranchRef {
  id: string;
  name: string;
}

export interface TransferSummaryDto {
  id: string;
  from: BranchRef;
  to: BranchRef;
  status: 'in_transit' | 'received' | 'cancelled';
  note: string | null;
  itemCount: number;
  createdAt: string;
  receivedAt: string | null;
  cancelledAt: string | null;
}

export interface TransferListDto {
  items: TransferSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TransferItemDto {
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  unit: string;
  quantitySent: number;
  /** Null until the transfer is received. */
  quantityReceived: number | null;
}

export interface TransferDetailDto extends TransferSummaryDto {
  createdByName: string | null;
  receivedByName: string | null;
  items: TransferItemDto[];
}
