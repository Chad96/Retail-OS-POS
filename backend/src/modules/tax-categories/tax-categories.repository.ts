import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import type { CreateTaxCategoryBody, TaxRateDto } from './tax-categories.schema.js';

export interface TaxCategoryRow {
  id: string;
  name: string;
  treatment: 'standard' | 'zero_rated' | 'exempt';
  is_active: boolean;
}

interface TaxRateRow {
  tax_category_id: string;
  rate_bps: number;
  effective_from: string;
}

/** Read through the caller's client, so Row Level Security applies. */
export async function loadTaxCategories(userDb: SupabaseClient, businessId: string) {
  const [categories, rates] = await Promise.all([
    userDb
      .from('tax_categories')
      .select('id, name, treatment, is_active')
      .eq('business_id', businessId)
      .order('name'),
    userDb
      .from('tax_rates')
      .select('tax_category_id, rate_bps, effective_from')
      .eq('business_id', businessId)
      .order('effective_from'),
  ]);
  throwIfError(categories.error);
  throwIfError(rates.error);

  const ratesByCategory = new Map<string, TaxRateDto[]>();
  for (const row of (rates.data ?? []) as TaxRateRow[]) {
    const list = ratesByCategory.get(row.tax_category_id) ?? [];
    list.push({ rateBps: row.rate_bps, effectiveFrom: row.effective_from });
    ratesByCategory.set(row.tax_category_id, list);
  }
  return {
    categories: (categories.data ?? []) as TaxCategoryRow[],
    ratesByCategory,
  };
}

/** The business's time zone, used to decide what "today" means for VAT. */
export async function findBusinessTimeZone(
  service: SupabaseClient,
  businessId: string,
): Promise<string> {
  const { data, error } = await service
    .from('businesses')
    .select('timezone')
    .eq('id', businessId)
    .maybeSingle();
  throwIfError(error);
  return (data as { timezone: string } | null)?.timezone ?? 'Africa/Johannesburg';
}

export async function rpcCreateTaxCategory(
  service: SupabaseClient,
  args: {
    actorUserId: string;
    businessId: string;
    body: CreateTaxCategoryBody;
    effectiveFrom: string;
  },
): Promise<string> {
  const { data, error } = await service.rpc('create_tax_category', {
    p_actor: args.actorUserId,
    p_business_id: args.businessId,
    p_name: args.body.name,
    p_treatment: args.body.treatment,
    p_rate_bps: args.body.rateBps,
    p_effective_from: args.effectiveFrom,
  });
  throwIfError(error);
  return data as string;
}

export async function rpcSetTaxRate(
  service: SupabaseClient,
  args: {
    actorUserId: string;
    businessId: string;
    taxCategoryId: string;
    rateBps: number;
    effectiveFrom: string;
  },
): Promise<void> {
  const { error } = await service.rpc('set_tax_rate', {
    p_actor: args.actorUserId,
    p_business_id: args.businessId,
    p_category_id: args.taxCategoryId,
    p_rate_bps: args.rateBps,
    p_effective_from: args.effectiveFrom,
  });
  throwIfError(error);
}
