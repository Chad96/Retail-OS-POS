import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { rateOn, todayIn } from '../../core/money/vat.js';
import {
  findBusinessTimeZone,
  loadTaxCategories,
  rpcCreateTaxCategory,
  rpcSetTaxRate,
} from './tax-categories.repository.js';
import type {
  AddRateBody,
  CreateTaxCategoryBody,
  TaxCategoryDto,
} from './tax-categories.schema.js';

export async function listTaxCategories(
  userDb: SupabaseClient,
  service: SupabaseClient,
  business: BusinessContext,
  now: Date = new Date(),
): Promise<TaxCategoryDto[]> {
  const [{ categories, ratesByCategory }, timeZone] = await Promise.all([
    loadTaxCategories(userDb, business.businessId),
    findBusinessTimeZone(service, business.businessId),
  ]);
  const today = todayIn(timeZone, now);

  return categories.map((category) => {
    const rates = ratesByCategory.get(category.id) ?? [];
    return {
      id: category.id,
      name: category.name,
      treatment: category.treatment,
      isActive: category.is_active,
      currentRateBps: rateOn(rates, today)?.rateBps ?? null,
      rates,
    };
  });
}

export async function createTaxCategory(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  body: CreateTaxCategoryBody,
  now: Date = new Date(),
): Promise<{ id: string }> {
  const timeZone = await findBusinessTimeZone(service, business.businessId);
  const id = await rpcCreateTaxCategory(service, {
    actorUserId,
    businessId: business.businessId,
    body,
    effectiveFrom: body.effectiveFrom ?? todayIn(timeZone, now),
  });
  return { id };
}

/** Adds a new DATED rate. Earlier rates are never changed (history is preserved). */
export function addTaxRate(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  taxCategoryId: string,
  body: AddRateBody,
): Promise<void> {
  return rpcSetTaxRate(service, {
    actorUserId,
    businessId: business.businessId,
    taxCategoryId,
    rateBps: body.rateBps,
    effectiveFrom: body.effectiveFrom,
  });
}
