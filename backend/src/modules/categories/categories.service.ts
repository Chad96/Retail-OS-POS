import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAudit } from '../../core/audit/audit.js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { throwIfError } from '../../core/db/db-errors.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import type { CategoryDto } from './categories.schema.js';

interface CategoryRow {
  id: string;
  name: string;
  is_active: boolean;
}

const toDto = (row: CategoryRow): CategoryDto => ({
  id: row.id,
  name: row.name,
  isActive: row.is_active,
});

/** Read through the caller's client so Row Level Security applies. */
export async function listCategories(
  userDb: SupabaseClient,
  business: BusinessContext,
  includeArchived: boolean,
): Promise<CategoryDto[]> {
  let query = userDb
    .from('categories')
    .select('id, name, is_active')
    .eq('business_id', business.businessId)
    .order('name');
  if (!includeArchived) query = query.eq('is_active', true);
  const { data, error } = await query;
  throwIfError(error);
  return ((data ?? []) as CategoryRow[]).map(toDto);
}

export async function createCategory(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  name: string,
): Promise<CategoryDto> {
  const { data, error } = await service
    .from('categories')
    .insert({ business_id: business.businessId, name })
    .select('id, name, is_active')
    .single();
  throwIfError(error);
  const category = toDto(data as CategoryRow);
  await recordAudit(service, {
    businessId: business.businessId,
    actorUserId,
    action: 'category.created',
    entityType: 'category',
    entityId: category.id,
    metadata: { name: category.name },
  });
  return category;
}

/** Always scoped by BOTH id and the verified business id. */
export async function updateCategory(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  categoryId: string,
  patch: { name?: string; isActive?: boolean },
): Promise<CategoryDto> {
  const changes: Record<string, unknown> = {};
  if (patch.name !== undefined) changes.name = patch.name;
  if (patch.isActive !== undefined) changes.is_active = patch.isActive;

  const { data, error } = await service
    .from('categories')
    .update(changes)
    .eq('id', categoryId)
    .eq('business_id', business.businessId)
    .select('id, name, is_active')
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Category not found');
  }
  const category = toDto(data as CategoryRow);
  await recordAudit(service, {
    businessId: business.businessId,
    actorUserId,
    action: patch.isActive === undefined ? 'category.updated' : 'category.status_changed',
    entityType: 'category',
    entityId: category.id,
    metadata: { fields: Object.keys(patch), isActive: category.isActive },
  });
  return category;
}
