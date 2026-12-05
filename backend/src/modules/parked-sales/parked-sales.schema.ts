import { z } from 'zod';
import { saleDiscount, saleItems } from '../sales/sales.schema.js';

/**
 * A parked sale is a saved basket: WHAT is in it, never what it costs. Prices,
 * VAT and availability are read again when it is resumed. Unknown fields are
 * rejected, exactly as for a real sale.
 */

/** Most baskets a branch may keep parked at once (a forgotten pile helps no one). */
export const MAX_PARKED_PER_BRANCH = 50;

export const parkSaleBody = z
  .object({
    branchId: z.uuid(),
    label: z.string().trim().min(1).max(60).optional(),
    items: saleItems,
    discount: saleDiscount.optional(),
  })
  .strict();

export const listParkedQuery = z.object({ branchId: z.uuid() }).strict();

export const parkedParams = z.object({ parkedId: z.uuid() }).strict();

export type ParkSaleBody = z.infer<typeof parkSaleBody>;

/** The shape stored in `parked_sales.cart`. */
export interface StoredCart {
  items: ParkSaleBody['items'];
  discount?: ParkSaleBody['discount'];
}

export interface ParkedSaleDto {
  id: string;
  branchId: string;
  label: string | null;
  /** What is in it, in words, written when it was parked. */
  summary: string;
  itemCount: number;
  parkedByName: string | null;
  createdAt: string;
}

export interface ParkedSaleListDto {
  items: ParkedSaleDto[];
}

/** What the till needs to put one line back in the basket, priced as of NOW. */
export interface ResumedLineDto {
  variantId: string;
  quantity: number;
  discount?: { type: 'percent' | 'amount'; value: number };
  /** Null when the item can no longer be sold (removed or switched off). */
  product: {
    productId: string;
    name: string;
    variantName: string;
    sku: string;
    unit: string;
    unitPriceCents: number;
    rateBps: number;
    tracksStock: boolean;
    imageUrl: string | null;
  } | null;
}

export interface ResumedSaleDto {
  id: string;
  label: string | null;
  discount?: StoredCart['discount'];
  lines: ResumedLineDto[];
}
