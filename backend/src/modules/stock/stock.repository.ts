import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type { AdjustmentBody, StockListQuery } from './stock.schema.js';

export interface StockRow {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string;
  unit: string;
  quantity: number | string;
  reorder_level: number | string | null;
  is_low: boolean;
  cost_price_cents: number | string | null;
  value_cents: number | string | null;
  total_count: number | string;
}

export interface SummaryRow {
  item_count: number | string;
  low_count: number | string;
  out_count: number | string;
  value_cents: number | string | null;
  uncosted_count: number | string;
}

export interface MovementRow {
  id: string;
  variant_id: string;
  quantity_delta: number | string;
  quantity_after: number | string;
  reason: string;
  note: string | null;
  reverses_movement_id: string | null;
  actor_user_id: string;
  created_at: string;
  product_variants: { name: string; sku: string; products: { name: string } } | null;
}

/** Whether the caller can use this branch (Row Level Security decides). */
export async function branchIsVisible(
  userDb: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<boolean> {
  const { data, error } = await userDb
    .from('branches')
    .select('id')
    .eq('business_id', businessId)
    .eq('id', branchId)
    .maybeSingle();
  throwIfError(error);
  return data !== null;
}

export async function searchStock(
  userDb: SupabaseClient,
  businessId: string,
  query: StockListQuery,
): Promise<StockRow[]> {
  const { data, error } = await userDb.rpc('search_stock', {
    p_business_id: businessId,
    p_branch_id: query.branchId,
    p_query: query.query ?? null,
    p_status: query.status,
    p_limit: query.pageSize,
    p_offset: (query.page - 1) * query.pageSize,
  });
  throwIfError(error);
  return (data ?? []) as StockRow[];
}

export async function loadSummary(
  userDb: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<SummaryRow | undefined> {
  const { data, error } = await userDb.rpc('stock_summary', {
    p_business_id: businessId,
    p_branch_id: branchId,
  });
  throwIfError(error);
  return ((data ?? []) as SummaryRow[])[0];
}

export async function loadMovements(
  userDb: SupabaseClient,
  businessId: string,
  branchId: string,
  variantId: string | undefined,
  page: number,
  pageSize: number,
): Promise<{ rows: MovementRow[]; total: number }> {
  let query = userDb
    .from('stock_movements')
    .select(
      'id, variant_id, quantity_delta, quantity_after, reason, note, reverses_movement_id, actor_user_id, created_at, product_variants(name, sku, products(name))',
      { count: 'exact' },
    )
    .eq('business_id', businessId)
    .eq('branch_id', branchId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (variantId) query = query.eq('variant_id', variantId);
  const { data, error, count } = await query;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as unknown as MovementRow[], total: count ?? 0 };
}

/** Which of these movements already have a reversal. */
export async function loadReversedIds(
  userDb: SupabaseClient,
  businessId: string,
  movementIds: string[],
): Promise<Set<string>> {
  if (movementIds.length === 0) return new Set();
  const { data, error } = await userDb
    .from('stock_movements')
    .select('reverses_movement_id')
    .eq('business_id', businessId)
    .in('reverses_movement_id', movementIds);
  throwIfError(error);
  return new Set(
    ((data ?? []) as Array<{ reverses_movement_id: string }>).map((r) => r.reverses_movement_id),
  );
}

/** Names come through the caller's client, so they only see who RLS allows. */
export async function loadActorNames(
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

export async function rpcRecordMovement(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  body: AdjustmentBody,
): Promise<{ movementId: string; quantityAfter: number }> {
  const { data, error } = await service.rpc('record_stock_movement', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_branch_id: body.branchId,
    p_variant_id: body.variantId,
    p_delta: body.quantity,
    p_reason: body.reason,
    p_note: body.note ?? null,
  });
  throwIfError(error);
  const result = data as { movement_id: string; quantity_after: number | string };
  return { movementId: result.movement_id, quantityAfter: Number(result.quantity_after) };
}

export async function rpcReverseMovement(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  movementId: string,
  note: string | undefined,
): Promise<{ movementId: string; quantityAfter: number }> {
  const { data, error } = await service.rpc('reverse_stock_movement', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_movement_id: movementId,
    p_note: note ?? null,
  });
  throwIfError(error);
  const result = data as { movement_id: string; quantity_after: number | string };
  return { movementId: result.movement_id, quantityAfter: Number(result.quantity_after) };
}

export async function rpcSetReorderLevel(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  branchId: string,
  variantId: string,
  level: number | null,
): Promise<void> {
  const { error } = await service.rpc('set_reorder_level', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_branch_id: branchId,
    p_variant_id: variantId,
    p_level: level,
  });
  throwIfError(error);
}
