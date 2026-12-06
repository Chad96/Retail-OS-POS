import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { throwIfError } from '../../core/db/db-errors.js';
import type {
  CatalogueSnapshotDto,
  OfflineSaleBody,
  OfflineSaleResultDto,
  OfflineSettingsBody,
  OfflineSettingsDto,
} from './offline.schema.js';

export async function getOfflineSettings(
  service: SupabaseClient,
  business: BusinessContext,
): Promise<OfflineSettingsDto> {
  const { data, error } = await service
    .from('business_settings')
    .select('offline_sales_enabled, offline_snapshot_max_age_days')
    .eq('business_id', business.businessId)
    .maybeSingle();
  throwIfError(error);
  return {
    enabled: data?.offline_sales_enabled ?? false,
    maxAgeDays: data?.offline_snapshot_max_age_days ?? 7,
  };
}

export async function setOfflineSettings(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  body: OfflineSettingsBody,
): Promise<OfflineSettingsDto> {
  const { data, error } = await service.rpc('set_offline_settings', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_enabled: body.enabled,
    p_max_age_days: body.maxAgeDays,
  });
  throwIfError(error);
  return data as OfflineSettingsDto;
}

/** The catalogue a till may keep for offline selling. The database builds and records it. */
export async function takeCatalogueSnapshot(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
): Promise<CatalogueSnapshotDto> {
  const { data, error } = await service.rpc('take_catalogue_snapshot', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
  });
  throwIfError(error);
  return data as CatalogueSnapshotDto;
}

/**
 * Records an offline sale. The database verifies the snapshot, prices the sale from it with
 * the same rules as any sale, assigns the invoice number, and notes any differences from
 * today's prices, VAT, availability and stock for a manager to review.
 */
export async function createOfflineSale(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  body: OfflineSaleBody,
): Promise<OfflineSaleResultDto> {
  const { data, error } = await service.rpc('create_offline_sale', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_branch_id: body.branchId,
    p_key: body.idempotencyKey,
    p_snapshot_id: body.snapshotId,
    p_sold_at: body.soldAt,
    p_device_id: body.deviceId,
    p_local_ref: body.localRef,
    p_items: body.items,
    p_cash_tendered_cents: body.cashTenderedCents,
  });
  throwIfError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- built by our own function; converted below
  const r = data as any;
  return {
    saleId: r.saleId,
    invoiceNumber: r.invoiceNumber,
    totalCents: Number(r.totalCents),
    vatCents: Number(r.vatCents),
    roundingCents: Number(r.roundingCents),
    amountDueCents: Number(r.amountDueCents),
    changeCents: Number(r.changeCents),
    replayed: Boolean(r.replayed),
    status: r.status,
    conflicts: r.conflicts ?? [],
    soldAt: r.soldAt,
  };
}
