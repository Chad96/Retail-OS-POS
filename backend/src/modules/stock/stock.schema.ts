import { z } from 'zod';

/** At most 3 decimals and within the database's range. */
const quantity = z
  .number()
  .finite()
  .refine((n) => Math.abs(n) <= 999_999_999, 'That quantity is too large')
  .refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, 'Use at most 3 decimals');

export const REASONS = [
  'opening_balance',
  'stock_in',
  'correction',
  'damaged',
  'expired',
  'lost',
  'returned_to_supplier',
] as const;

const note = z.string().trim().max(500);

export const stockListQuery = z
  .object({
    branchId: z.uuid(),
    query: z.string().trim().max(100).optional(),
    status: z.enum(['all', 'low', 'out']).default('all'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const branchQuery = z.object({ branchId: z.uuid() }).strict();

export const movementsQuery = z
  .object({
    branchId: z.uuid(),
    variantId: z.uuid().optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const adjustmentBody = z
  .object({
    branchId: z.uuid(),
    variantId: z.uuid(),
    /** Positive adds stock, negative removes it. */
    quantity: quantity.refine((n) => n !== 0, 'Enter a quantity other than zero'),
    reason: z.enum(REASONS),
    note: note.optional(),
  })
  .strict();

export const reverseBody = z.object({ note: note.optional() }).strict();

export const reorderLevelBody = z
  .object({
    branchId: z.uuid(),
    variantId: z.uuid(),
    reorderLevel: quantity.refine((n) => n >= 0, 'Use zero or more').nullable(),
  })
  .strict();

export const movementParams = z.object({ movementId: z.uuid() }).strict();

export type StockListQuery = z.infer<typeof stockListQuery>;
export type MovementsQuery = z.infer<typeof movementsQuery>;
export type AdjustmentBody = z.infer<typeof adjustmentBody>;
export type ReorderLevelBody = z.infer<typeof reorderLevelBody>;

export interface StockItemDto {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  unit: string;
  quantity: number;
  reorderLevel: number | null;
  isLow: boolean;
  /** Only for people who may see costs; null for everyone else. */
  costPriceCents: number | null;
  valueCents: number | null;
}

export interface StockListDto {
  items: StockItemDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StockSummaryDto {
  itemCount: number;
  lowCount: number;
  outCount: number;
  valueCents: number | null;
  uncostedCount: number;
}

export interface MovementDto {
  id: string;
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  quantityDelta: number;
  quantityAfter: number;
  reason: string;
  note: string | null;
  reversesMovementId: string | null;
  reversed: boolean;
  actorName: string | null;
  createdAt: string;
}

export interface MovementListDto {
  items: MovementDto[];
  total: number;
  page: number;
  pageSize: number;
}
