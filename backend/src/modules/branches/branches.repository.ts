import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import type { BranchDto, CreateBranchBody, UpdateBranchBody } from './branches.schema.js';

interface BranchRow {
  id: string;
  name: string;
  code: string;
  address: string | null;
  phone: string | null;
  is_active: boolean;
}

const COLUMNS = 'id, name, code, address, phone, is_active';

const toDto = (row: BranchRow): BranchDto => ({
  id: row.id,
  name: row.name,
  code: row.code,
  address: row.address,
  phone: row.phone,
  isActive: row.is_active,
});

/** Read through the caller's client: RLS limits this to branches they may use. */
export async function listBranches(
  userDb: SupabaseClient,
  businessId: string,
): Promise<BranchDto[]> {
  const { data, error } = await userDb
    .from('branches')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .order('name');
  throwIfError(error);
  return ((data ?? []) as BranchRow[]).map(toDto);
}

export async function insertBranch(
  service: SupabaseClient,
  businessId: string,
  body: CreateBranchBody,
): Promise<BranchDto> {
  const { data, error } = await service
    .from('branches')
    .insert({
      business_id: businessId,
      name: body.name,
      code: body.code.toUpperCase(),
      address: body.address ?? null,
      phone: body.phone ?? null,
    })
    .select(COLUMNS)
    .single();
  throwIfError(error);
  return toDto(data as BranchRow);
}

export async function countActiveBranchesExcept(
  service: SupabaseClient,
  businessId: string,
  exceptBranchId: string,
): Promise<number> {
  const { count, error } = await service
    .from('branches')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .eq('is_active', true)
    .neq('id', exceptBranchId);
  throwIfError(error);
  return count ?? 0;
}

/** Always scoped by BOTH id and the verified business id. */
export async function patchBranch(
  service: SupabaseClient,
  businessId: string,
  branchId: string,
  body: UpdateBranchBody,
): Promise<BranchDto> {
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.address !== undefined) patch.address = body.address;
  if (body.phone !== undefined) patch.phone = body.phone;
  if (body.isActive !== undefined) patch.is_active = body.isActive;

  const { data, error } = await service
    .from('branches')
    .update(patch)
    .eq('id', branchId)
    .eq('business_id', businessId)
    .select(COLUMNS)
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Branch not found');
  }
  return toDto(data as BranchRow);
}
