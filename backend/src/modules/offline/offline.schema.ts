import { z } from 'zod';

/** Offline selling is off until an owner or manager switches it on. */
export const offlineSettingsBody = z
  .object({
    enabled: z.boolean(),
    /** How old a downloaded snapshot may be when an offline sale is synced. */
    maxAgeDays: z.number().int().min(1).max(30),
  })
  .strict();

export type OfflineSettingsBody = z.infer<typeof offlineSettingsBody>;

export interface OfflineSettingsDto {
  enabled: boolean;
  maxAgeDays: number;
}

/** One item a till may sell while disconnected. No costs, stock or customer data. */
export interface SnapshotItemDto {
  variantId: string;
  productId: string;
  name: string;
  variantName: string;
  sku: string;
  barcodes: string[];
  unit: string;
  tracksStock: boolean;
  priceCents: number;
  taxCategory: string;
  taxTreatment: 'standard' | 'zero_rated' | 'exempt';
  rateBps: number;
  category: string;
}

export interface CatalogueSnapshotDto {
  snapshotId: string;
  takenAt: string;
  contentHash: string;
  businessId: string;
  timezone: string;
  rateAsOf: string;
  maxAgeDays: number;
  itemCount: number;
  items: SnapshotItemDto[];
}

/**
 * An offline cash sale, sent when the till is back online. It carries what was sold and
 * the cash handed over, plus where the prices came from; never a price, VAT rate, total,
 * discount, customer or cashier. The server prices the sale from the snapshot.
 */
export const offlineSaleBody = z
  .object({
    /** Made once when the sale is rung up and kept on the device, so a retry is safe. */
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
    branchId: z.uuid(),
    snapshotId: z.uuid(),
    /** When the sale was made, by the till's clock. */
    soldAt: z.iso.datetime({ offset: true }),
    deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    /** The reference printed on the provisional receipt. */
    localRef: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/),
    items: z
      .array(
        z
          .object({
            variantId: z.uuid(),
            quantity: z.number().positive().max(999999),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    cashTenderedCents: z.number().int().min(0).max(9_999_999_999),
  })
  .strict();

export type OfflineSaleBody = z.infer<typeof offlineSaleBody>;

export type OfflineConflictDto =
  | {
      kind: 'price_changed';
      variantId: string;
      description: string;
      soldCents: number;
      currentCents: number;
    }
  | {
      kind: 'rate_changed';
      variantId: string;
      description: string;
      soldBps: number;
      currentBps: number;
    }
  | { kind: 'no_longer_for_sale'; variantId: string; description: string }
  | { kind: 'stock_recount'; variantId: string; description: string; quantityAfter: number };

export interface OfflineSaleResultDto {
  saleId: string;
  invoiceNumber: string;
  totalCents: number;
  vatCents: number;
  roundingCents: number;
  amountDueCents: number;
  changeCents: number;
  replayed: boolean;
  /** `needs_review` when anything differs from today; see conflicts. */
  status: 'synced' | 'needs_review' | 'reviewed';
  conflicts: OfflineConflictDto[];
  soldAt: string;
}

/** Flagged offline sales, for a manager to look at. */
export const offlineReviewQuery = z
  .object({
    status: z.enum(['needs_review', 'reviewed', 'all']).default('needs_review'),
    /** Leave out for every branch the caller may use. */
    branchId: z.uuid().optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const offlineReviewParams = z.object({ saleId: z.uuid() });

export const reviewOfflineSaleBody = z
  .object({ note: z.string().trim().max(500).optional() })
  .strict();

export type OfflineReviewQuery = z.infer<typeof offlineReviewQuery>;
export type ReviewOfflineSaleBody = z.infer<typeof reviewOfflineSaleBody>;

export interface OfflineReviewItemDto {
  saleId: string;
  invoiceNumber: string;
  branchId: string;
  branchName: string;
  cashierName: string;
  totalCents: number;
  soldAt: string;
  syncedAt: string;
  deviceId: string;
  localRef: string;
  status: 'synced' | 'needs_review' | 'reviewed';
  conflicts: OfflineConflictDto[];
  reviewedByName: string;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface OfflineReviewListDto {
  items: OfflineReviewItemDto[];
  total: number;
  /** Flagged sales still waiting for a person, across the branches the caller may use. */
  awaitingReview: number;
}
