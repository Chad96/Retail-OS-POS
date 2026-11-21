import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import type { BusinessDto, CreateBusinessBody, UpdateBusinessBody } from './businesses.schema.js';

interface BusinessRow {
  id: string;
  name: string;
  vat_number: string | null;
  currency_code: string;
  timezone: string;
}

const toDto = (row: BusinessRow): BusinessDto => ({
  id: row.id,
  name: row.name,
  vatNumber: row.vat_number,
  currencyCode: row.currency_code,
  timezone: row.timezone,
});

/** Atomically creates the business, its first branch, roles and the owner membership. */
export async function createBusinessWithOwner(
  service: SupabaseClient,
  actorUserId: string,
  body: CreateBusinessBody,
): Promise<string> {
  const { data, error } = await service.rpc('create_business', {
    p_actor: actorUserId,
    p_name: body.name,
    p_vat_number: body.vatNumber ?? null,
    p_branch_name: body.branchName,
    p_branch_code: body.branchCode,
  });
  throwIfError(error);
  return data as string;
}

/** Read through the caller's own client so Row Level Security applies. */
export async function findBusiness(
  userDb: SupabaseClient,
  businessId: string,
): Promise<BusinessDto> {
  const { data, error } = await userDb
    .from('businesses')
    .select('id, name, vat_number, currency_code, timezone')
    .eq('id', businessId)
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Business not found');
  }
  return toDto(data as BusinessRow);
}

export async function updateBusiness(
  service: SupabaseClient,
  businessId: string,
  body: UpdateBusinessBody,
): Promise<BusinessDto> {
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.vatNumber !== undefined) patch.vat_number = body.vatNumber;

  const { data, error } = await service
    .from('businesses')
    .update(patch)
    .eq('id', businessId)
    .select('id, name, vat_number, currency_code, timezone')
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Business not found');
  }
  return toDto(data as BusinessRow);
}
