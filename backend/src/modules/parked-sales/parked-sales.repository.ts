import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import type { StoredCart } from './parked-sales.schema.js';

export interface ParkedRow {
  id: string;
  branch_id: string;
  parked_by: string;
  label: string | null;
  cart: StoredCart;
  item_count: number;
  summary: string;
  created_at: string;
}

const COLUMNS = 'id, branch_id, parked_by, label, cart, item_count, summary, created_at';

/** A branch's parked sales, oldest first (Row Level Security applies). */
export async function loadParkedList(
  userDb: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<ParkedRow[]> {
  const { data, error } = await userDb
    .from('parked_sales')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .eq('branch_id', branchId)
    .order('created_at', { ascending: true });
  throwIfError(error);
  return (data ?? []) as ParkedRow[];
}

/** One parked sale, if the caller may see it (Row Level Security applies). */
export async function loadParked(
  userDb: SupabaseClient,
  businessId: string,
  parkedId: string,
): Promise<ParkedRow | null> {
  const { data, error } = await userDb
    .from('parked_sales')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .eq('id', parkedId)
    .maybeSingle();
  throwIfError(error);
  return (data as ParkedRow | null) ?? null;
}

export async function countParked(
  service: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<number> {
  const { count, error } = await service
    .from('parked_sales')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .eq('branch_id', branchId);
  throwIfError(error);
  return count ?? 0;
}

export async function insertParked(
  service: SupabaseClient,
  row: {
    businessId: string;
    branchId: string;
    parkedBy: string;
    label: string | null;
    cart: StoredCart;
    itemCount: number;
    summary: string;
  },
): Promise<ParkedRow> {
  const { data, error } = await service
    .from('parked_sales')
    .insert({
      business_id: row.businessId,
      branch_id: row.branchId,
      parked_by: row.parkedBy,
      label: row.label,
      cart: row.cart,
      item_count: row.itemCount,
      summary: row.summary,
    })
    .select(COLUMNS)
    .single();
  throwIfError(error);
  return data as ParkedRow;
}

/**
 * Removes a parked sale and hands back what it held, in ONE statement, so two
 * tills cannot both resume the same basket. Null when it was already gone.
 */
export async function takeParked(
  service: SupabaseClient,
  businessId: string,
  parkedId: string,
): Promise<ParkedRow | null> {
  const { data, error } = await service
    .from('parked_sales')
    .delete()
    .eq('business_id', businessId)
    .eq('id', parkedId)
    .select(COLUMNS)
    .maybeSingle();
  throwIfError(error);
  return (data as ParkedRow | null) ?? null;
}
