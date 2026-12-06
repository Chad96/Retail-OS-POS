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
