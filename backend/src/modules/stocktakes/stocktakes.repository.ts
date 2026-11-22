import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  ListStocktakesQuery,
  RecordCountBody,
  StartStocktakeBody,
  StocktakeLinesQuery,
  StocktakeStatus,
} from './stocktakes.schema.js';

export interface StocktakeRow {
  id: string;
  branch_id: string;
  name: string;
  category_id: string | null;
  status: StocktakeStatus;
  started_by: string;
  started_at: string;
  completed_at: string | null;
  cancelled_at: string | null;
}

export interface LineRow {
  variant_id: string;
  product_name: string;
  variant_name: string;
  sku: string;
  unit: string;
  expected_quantity: number | string | null;
  counted_quantity: number | string | null;
  variance: number | string | null;
  total_count: number | string;
}

const COLUMNS =
  'id, branch_id, name, category_id, status, started_by, started_at, completed_at, cancelled_at';

export async function loadStocktakes(
  userDb: SupabaseClient,
  businessId: string,
  query: ListStocktakesQuery,
): Promise<{ rows: StocktakeRow[]; total: number }> {
  let request = userDb
    .from('stocktakes')
    .select(COLUMNS, { count: 'exact' })
    .eq('business_id', businessId)
    .eq('branch_id', query.branchId)
    .order('started_at', { ascending: false })
    .order('id', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status !== 'all') request = request.eq('status', query.status);
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as StocktakeRow[], total: count ?? 0 };
}

export async function loadStocktake(
  userDb: SupabaseClient,
  businessId: string,
  stocktakeId: string,
): Promise<StocktakeRow | null> {
  const { data, error } = await userDb
    .from('stocktakes')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .eq('id', stocktakeId)
    .maybeSingle();
  throwIfError(error);
  return (data as StocktakeRow | null) ?? null;
}

export async function loadProgress(
  userDb: SupabaseClient,
  businessId: string,
  stocktakeId: string,
): Promise<{ total: number; counted: number; withVariance: number }> {
  const { data, error } = await userDb.rpc('stocktake_progress', {
    p_business_id: businessId,
    p_stocktake_id: stocktakeId,
  });
  throwIfError(error);
  const row = (
    (data ?? []) as Array<{
      total: number | string;
      counted: number | string;
      with_variance: number | string;
    }>
  )[0];
  return {
    total: Number(row?.total ?? 0),
    counted: Number(row?.counted ?? 0),
    withVariance: Number(row?.with_variance ?? 0),
  };
}

export async function searchLines(
  userDb: SupabaseClient,
  businessId: string,
  stocktakeId: string,
  query: StocktakeLinesQuery,
  page = query.page,
  pageSize = query.pageSize,
): Promise<LineRow[]> {
  const { data, error } = await userDb.rpc('search_stocktake_lines', {
    p_business_id: businessId,
    p_stocktake_id: stocktakeId,
    p_query: query.query ?? null,
    p_filter: query.filter,
    p_limit: pageSize,
    p_offset: (page - 1) * pageSize,
  });
  throwIfError(error);
  return (data ?? []) as LineRow[];
}

export async function loadCategoryNames(
  userDb: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await userDb
    .from('categories')
    .select('id, name')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  return new Map(((data ?? []) as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]));
}

export async function loadBranchNames(
  service: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await service
    .from('branches')
    .select('id, name')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  return new Map(((data ?? []) as Array<{ id: string; name: string }>).map((b) => [b.id, b.name]));
}

export async function loadPersonNames(
  userDb: SupabaseClient,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await userDb.from('profiles').select('id, full_name').in('id', userIds);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ id: string; full_name: string }>).map((p) => [p.id, p.full_name]),
  );
}

export async function rpcStart(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  body: StartStocktakeBody,
): Promise<string> {
  const { data, error } = await service.rpc('start_stocktake', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_branch_id: body.branchId,
    p_name: body.name,
    p_category_id: body.categoryId ?? null,
  });
  throwIfError(error);
  return data as string;
}

export async function rpcRecordCount(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  stocktakeId: string,
  body: RecordCountBody,
): Promise<{ expected: number | null; variance: number | null }> {
  const { data, error } = await service.rpc('record_stocktake_count', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_stocktake_id: stocktakeId,
    p_variant_id: body.variantId,
    p_counted: body.counted,
  });
  throwIfError(error);
  const result = data as { expected: number | string | null; variance: number | string | null };
  return {
    expected: result.expected === null ? null : Number(result.expected),
    variance: result.variance === null ? null : Number(result.variance),
  };
}

export async function rpcComplete(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  stocktakeId: string,
): Promise<{ adjusted: number; unchanged: number; uncounted: number }> {
  const { data, error } = await service.rpc('complete_stocktake', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_stocktake_id: stocktakeId,
  });
  throwIfError(error);
  const result = data as { adjusted: number; unchanged: number; uncounted: number };
  return {
    adjusted: Number(result.adjusted),
    unchanged: Number(result.unchanged),
    uncounted: Number(result.uncounted),
  };
}

export async function rpcCancel(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  stocktakeId: string,
): Promise<void> {
  const { error } = await service.rpc('cancel_stocktake', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_stocktake_id: stocktakeId,
  });
  throwIfError(error);
}
