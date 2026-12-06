import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { throwIfError } from '../../core/db/db-errors.js';
import type {
  CatalogueSnapshotDto,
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
