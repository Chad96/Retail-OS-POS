import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  CreateRewardBody,
  LedgerQuery,
  UpdateLoyaltySettingsBody,
  UpdateRewardBody,
} from './loyalty.schema.js';

export interface RewardRow {
  id: string;
  name: string;
  points_cost: number;
  discount_cents: number | string;
  is_active: boolean;
}

const REWARD_COLUMNS = 'id, name, points_cost, discount_cents, is_active';

export async function loadSettings(
  userDb: SupabaseClient,
  businessId: string,
): Promise<{ enabled: boolean; points_per_rand: number } | null> {
  const { data, error } = await userDb
    .from('loyalty_settings')
    .select('enabled, points_per_rand')
    .eq('business_id', businessId)
    .maybeSingle();
  throwIfError(error);
  return (data as { enabled: boolean; points_per_rand: number } | null) ?? null;
}

export async function loadRewards(
  userDb: SupabaseClient,
  businessId: string,
  activeOnly: boolean,
): Promise<RewardRow[]> {
  let request = userDb
    .from('loyalty_rewards')
    .select(REWARD_COLUMNS)
    .eq('business_id', businessId)
    .order('points_cost')
    .order('name');
  if (activeOnly) request = request.eq('is_active', true);
  const { data, error } = await request;
  throwIfError(error);
  return (data ?? []) as RewardRow[];
}

export async function loadReward(
  userDb: SupabaseClient,
  businessId: string,
  rewardId: string,
): Promise<RewardRow | null> {
  const { data, error } = await userDb
    .from('loyalty_rewards')
    .select(REWARD_COLUMNS)
    .eq('business_id', businessId)
    .eq('id', rewardId)
    .maybeSingle();
  throwIfError(error);
  return (data as RewardRow | null) ?? null;
}

export async function upsertSettings(
  service: SupabaseClient,
  businessId: string,
  actorUserId: string,
  body: UpdateLoyaltySettingsBody,
): Promise<void> {
  const { error } = await service.from('loyalty_settings').upsert(
    {
      business_id: businessId,
      enabled: body.enabled,
      points_per_rand: body.pointsPerRand,
      updated_by: actorUserId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'business_id' },
  );
  throwIfError(error);
}

export async function insertReward(
  service: SupabaseClient,
  businessId: string,
  body: CreateRewardBody,
): Promise<RewardRow> {
  const { data, error } = await service
    .from('loyalty_rewards')
    .insert({
      business_id: businessId,
      name: body.name,
      points_cost: body.pointsCost,
      discount_cents: body.discountCents,
    })
    .select(REWARD_COLUMNS)
    .single();
  throwIfError(error);
  return data as RewardRow;
}

export async function patchReward(
  service: SupabaseClient,
  businessId: string,
  rewardId: string,
  body: UpdateRewardBody,
): Promise<void> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.name !== undefined) patch.name = body.name;
  if (body.pointsCost !== undefined) patch.points_cost = body.pointsCost;
  if (body.discountCents !== undefined) patch.discount_cents = body.discountCents;
  if (body.isActive !== undefined) patch.is_active = body.isActive;
  const { error } = await service
    .from('loyalty_rewards')
    .update(patch)
    .eq('business_id', businessId)
    .eq('id', rewardId);
  throwIfError(error);
}

/** The three customer operations are database functions that re-check authority. */
export async function rpcCustomerLoyalty(
  service: SupabaseClient,
  fn: 'enrol_loyalty' | 'leave_loyalty',
  actorUserId: string,
  businessId: string,
  customerId: string,
): Promise<void> {
  const { error } = await service.rpc(fn, {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_customer_id: customerId,
  });
  throwIfError(error);
}

export async function rpcAdjustLoyalty(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  customerId: string,
  points: number,
  reason: string,
): Promise<void> {
  const { error } = await service.rpc('adjust_loyalty', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_customer_id: customerId,
    p_points: points,
    p_reason: reason,
  });
  throwIfError(error);
}

export interface LedgerRow {
  id: string;
  points: number;
  reason: 'earn' | 'redeem' | 'refund' | 'adjustment';
  note: string | null;
  sale_id: string | null;
  created_by: string | null;
  created_at: string;
}

/** A customer's points history, newest first. Needs loyalty.manage (Row Level Security). */
export async function loadLedger(
  userDb: SupabaseClient,
  businessId: string,
  customerId: string,
  query: LedgerQuery,
): Promise<{ rows: LedgerRow[]; total: number }> {
  const { data, error, count } = await userDb
    .from('loyalty_ledger')
    .select('id, points, reason, note, sale_id, created_by, created_at', { count: 'exact' })
    .eq('business_id', businessId)
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .order('id')
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as LedgerRow[], total: count ?? 0 };
}

export async function loadInvoiceNumbers(
  userDb: SupabaseClient,
  businessId: string,
  saleIds: string[],
): Promise<Map<string, string>> {
  if (saleIds.length === 0) return new Map();
  const { data, error } = await userDb
    .from('sales')
    .select('id, invoice_number')
    .eq('business_id', businessId)
    .in('id', saleIds);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ id: string; invoice_number: string }>).map((s) => [
      s.id,
      s.invoice_number,
    ]),
  );
}

/** What a sale earned and spent, for its receipt. Read with the service client. */
export async function loadSaleLoyalty(
  service: SupabaseClient,
  businessId: string,
  saleId: string,
): Promise<Array<{ points: number; reason: string; note: string | null }>> {
  const { data, error } = await service
    .from('loyalty_ledger')
    .select('points, reason, note')
    .eq('business_id', businessId)
    .eq('sale_id', saleId)
    .in('reason', ['earn', 'redeem']);
  throwIfError(error);
  return (data ?? []) as Array<{ points: number; reason: string; note: string | null }>;
}
