import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type { CreateTransferBody, ListTransfersQuery, ReceiveBody } from './transfers.schema.js';

export interface TransferRow {
  id: string;
  from_branch_id: string;
  to_branch_id: string;
  status: 'in_transit' | 'received' | 'cancelled';
  note: string | null;
  created_by: string;
  created_at: string;
  received_by: string | null;
  received_at: string | null;
  cancelled_at: string | null;
  stock_transfer_items: Array<{ count: number }>;
}

export interface TransferItemRow {
  variant_id: string;
  quantity_sent: number | string;
  quantity_received: number | string | null;
  product_variants: { name: string; sku: string; products: { name: string; unit: string } } | null;
}

const COLUMNS =
  'id, from_branch_id, to_branch_id, status, note, created_by, created_at, received_by, received_at, cancelled_at, stock_transfer_items(count)';

/** Transfers that involve a branch, as sender or receiver (Row Level Security applies). */
export async function loadTransfers(
  userDb: SupabaseClient,
  businessId: string,
  query: ListTransfersQuery,
): Promise<{ rows: TransferRow[]; total: number }> {
  let request = userDb
    .from('stock_transfers')
    .select(COLUMNS, { count: 'exact' })
    .eq('business_id', businessId)
    .or(`from_branch_id.eq.${query.branchId},to_branch_id.eq.${query.branchId}`)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status !== 'all') request = request.eq('status', query.status);
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as unknown as TransferRow[], total: count ?? 0 };
}

export async function loadTransfer(
  userDb: SupabaseClient,
  businessId: string,
  transferId: string,
): Promise<TransferRow | null> {
  const { data, error } = await userDb
    .from('stock_transfers')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .eq('id', transferId)
    .maybeSingle();
  throwIfError(error);
  return (data as unknown as TransferRow | null) ?? null;
}

export async function loadTransferItems(
  userDb: SupabaseClient,
  businessId: string,
  transferId: string,
): Promise<TransferItemRow[]> {
  const { data, error } = await userDb
    .from('stock_transfer_items')
    .select(
      'variant_id, quantity_sent, quantity_received, product_variants(name, sku, products(name, unit))',
    )
    .eq('business_id', businessId)
    .eq('transfer_id', transferId);
  throwIfError(error);
  return (data ?? []) as unknown as TransferItemRow[];
}

/**
 * Branch names for a transfer. The other branch may be one the viewer cannot
 * use, but they can see the transfer, so its name is shown too; the lookup is
 * limited to this business.
 */
export async function loadBranchNames(
  service: SupabaseClient,
  businessId: string,
  branchIds: string[],
): Promise<Map<string, string>> {
  if (branchIds.length === 0) return new Map();
  const { data, error } = await service
    .from('branches')
    .select('id, name')
    .eq('business_id', businessId)
    .in('id', branchIds);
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

export async function rpcCreateTransfer(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  body: CreateTransferBody,
): Promise<string> {
  const { data, error } = await service.rpc('create_stock_transfer', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_from_branch_id: body.fromBranchId,
    p_to_branch_id: body.toBranchId,
    p_note: body.note ?? null,
    p_items: body.items,
  });
  throwIfError(error);
  return data as string;
}

export async function rpcReceiveTransfer(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  transferId: string,
  body: ReceiveBody,
): Promise<{ shortItems: number }> {
  const { data, error } = await service.rpc('receive_stock_transfer', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_transfer_id: transferId,
    p_items: body.items ?? null,
  });
  throwIfError(error);
  return { shortItems: Number((data as { short_items: number }).short_items) };
}

export async function rpcCancelTransfer(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  transferId: string,
): Promise<void> {
  const { error } = await service.rpc('cancel_stock_transfer', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_transfer_id: transferId,
  });
  throwIfError(error);
}
