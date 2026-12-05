import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  CloseShiftBody,
  CloseShiftResultDto,
  CreateRegisterBody,
  ListShiftsQuery,
  OpenShiftBody,
  RecordMovementBody,
  ReviewResultDto,
  UpdateRegisterBody,
} from './registers.schema.js';

export interface RegisterRow {
  id: string;
  branch_id: string;
  name: string;
  is_active: boolean;
  variance_limit_cents: number | string;
  payout_limit_cents: number | string;
}

export interface ShiftRow {
  id: string;
  branch_id: string;
  register_id: string;
  opened_by: string;
  opened_at: string;
  opening_float_cents: number | string;
  status: 'open' | 'closed';
  closed_by: string | null;
  closed_at: string | null;
  counted_cents: number | string | null;
  expected_cents: number | string | null;
  variance_cents: number | string | null;
  variance_reason: string | null;
  closing_note: string | null;
  review_required: boolean;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
}

export interface MovementRow {
  id: string;
  kind: 'cash_in' | 'cash_out' | 'payout';
  amount_cents: number | string;
  reason: string;
  recorded_by: string;
  approved_by: string | null;
  created_at: string;
}

const REGISTER_COLUMNS = 'id, branch_id, name, is_active, variance_limit_cents, payout_limit_cents';
const SHIFT_COLUMNS =
  'id, branch_id, register_id, opened_by, opened_at, opening_float_cents, status, closed_by, closed_at, counted_cents, expected_cents, variance_cents, variance_reason, closing_note, review_required, reviewed_by, reviewed_at, review_note';

/** A branch's registers (Row Level Security applies). */
export async function loadRegisters(
  userDb: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<RegisterRow[]> {
  const { data, error } = await userDb
    .from('registers')
    .select(REGISTER_COLUMNS)
    .eq('business_id', businessId)
    .eq('branch_id', branchId)
    .order('name');
  throwIfError(error);
  return (data ?? []) as RegisterRow[];
}

export async function loadRegister(
  userDb: SupabaseClient,
  businessId: string,
  registerId: string,
): Promise<RegisterRow | null> {
  const { data, error } = await userDb
    .from('registers')
    .select(REGISTER_COLUMNS)
    .eq('business_id', businessId)
    .eq('id', registerId)
    .maybeSingle();
  throwIfError(error);
  return (data as RegisterRow | null) ?? null;
}

/**
 * Whether a branch has an active register, which makes selling there need an open
 * shift. Read with the service client, but only for a branch the server has
 * already verified for this request.
 */
export async function branchHasActiveRegister(
  service: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<boolean> {
  const { count, error } = await service
    .from('registers')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .eq('branch_id', branchId)
    .eq('is_active', true);
  throwIfError(error);
  return (count ?? 0) > 0;
}

/** Open shifts on the given registers. Read with the service client so a cashier can see who has a till. */
export async function loadOpenShiftsForRegisters(
  service: SupabaseClient,
  businessId: string,
  registerIds: string[],
): Promise<ShiftRow[]> {
  if (registerIds.length === 0) return [];
  const { data, error } = await service
    .from('shifts')
    .select(SHIFT_COLUMNS)
    .eq('business_id', businessId)
    .eq('status', 'open')
    .in('register_id', registerIds);
  throwIfError(error);
  return (data ?? []) as ShiftRow[];
}

export async function insertRegister(
  service: SupabaseClient,
  businessId: string,
  body: CreateRegisterBody,
): Promise<RegisterRow> {
  const { data, error } = await service
    .from('registers')
    .insert({
      business_id: businessId,
      branch_id: body.branchId,
      name: body.name,
      ...(body.varianceLimitCents !== undefined
        ? { variance_limit_cents: body.varianceLimitCents }
        : {}),
      ...(body.payoutLimitCents !== undefined ? { payout_limit_cents: body.payoutLimitCents } : {}),
    })
    .select(REGISTER_COLUMNS)
    .single();
  throwIfError(error);
  return data as RegisterRow;
}

export async function patchRegister(
  service: SupabaseClient,
  businessId: string,
  registerId: string,
  body: UpdateRegisterBody,
): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.isActive !== undefined) patch.is_active = body.isActive;
  if (body.varianceLimitCents !== undefined) patch.variance_limit_cents = body.varianceLimitCents;
  if (body.payoutLimitCents !== undefined) patch.payout_limit_cents = body.payoutLimitCents;
  const { error } = await service
    .from('registers')
    .update(patch)
    .eq('business_id', businessId)
    .eq('id', registerId);
  throwIfError(error);
}

export async function loadShift(
  userDb: SupabaseClient,
  businessId: string,
  shiftId: string,
): Promise<ShiftRow | null> {
  const { data, error } = await userDb
    .from('shifts')
    .select(SHIFT_COLUMNS)
    .eq('business_id', businessId)
    .eq('id', shiftId)
    .maybeSingle();
  throwIfError(error);
  return (data as ShiftRow | null) ?? null;
}

/** The caller's own open shift at a branch (Row Level Security applies). */
export async function loadMyOpenShift(
  userDb: SupabaseClient,
  businessId: string,
  branchId: string,
  userId: string,
): Promise<ShiftRow | null> {
  const { data, error } = await userDb
    .from('shifts')
    .select(SHIFT_COLUMNS)
    .eq('business_id', businessId)
    .eq('branch_id', branchId)
    .eq('opened_by', userId)
    .eq('status', 'open')
    .maybeSingle();
  throwIfError(error);
  return (data as ShiftRow | null) ?? null;
}

/** A branch's shifts, newest first (Row Level Security: a cashier sees only their own). */
export async function loadShifts(
  userDb: SupabaseClient,
  businessId: string,
  query: ListShiftsQuery,
): Promise<{ rows: ShiftRow[]; total: number }> {
  let request = userDb
    .from('shifts')
    .select(SHIFT_COLUMNS, { count: 'exact' })
    .eq('business_id', businessId)
    .eq('branch_id', query.branchId)
    .order('opened_at', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status) request = request.eq('status', query.status);
  if (query.needsReview) {
    request = request.eq('status', 'closed').eq('review_required', true).is('reviewed_at', null);
  }
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as ShiftRow[], total: count ?? 0 };
}

/** Names of the people who worked shifts. Scoped to ids found in this business's own records. */
export async function loadStaffNames(
  service: SupabaseClient,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await service.from('profiles').select('id, full_name').in('id', userIds);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ id: string; full_name: string }>).map((p) => [p.id, p.full_name]),
  );
}

export async function rpcOpenShift(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  body: OpenShiftBody,
): Promise<{ shiftId: string }> {
  const { data, error } = await service.rpc('open_shift', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_register_id: body.registerId,
    p_opening_float_cents: body.openingFloatCents,
  });
  throwIfError(error);
  return { shiftId: (data as { shiftId: string }).shiftId };
}

export async function rpcCloseShift(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  shiftId: string,
  body: CloseShiftBody,
): Promise<CloseShiftResultDto> {
  const { data, error } = await service.rpc('close_shift', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_shift_id: shiftId,
    p_counted_cents: body.countedCents,
    p_reason: body.reason ?? null,
    p_note: body.note ?? null,
  });
  throwIfError(error);
  const r = data as Record<string, number | string | boolean>;
  return {
    shiftId: String(r.shiftId),
    countedCents: Number(r.countedCents),
    expectedCents: Number(r.expectedCents),
    varianceCents: Number(r.varianceCents),
    reviewRequired: Boolean(r.reviewRequired),
    forced: Boolean(r.forced),
  };
}

/** The cash movements on a shift, oldest first (Row Level Security applies). */
export async function loadMovements(
  userDb: SupabaseClient,
  businessId: string,
  shiftId: string,
): Promise<MovementRow[]> {
  const { data, error } = await userDb
    .from('cash_movements')
    .select('id, kind, amount_cents, reason, recorded_by, approved_by, created_at')
    .eq('business_id', businessId)
    .eq('shift_id', shiftId)
    .order('created_at');
  throwIfError(error);
  return (data ?? []) as MovementRow[];
}

export async function rpcRecordMovement(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  shiftId: string,
  body: RecordMovementBody,
): Promise<{ movementId: string; kind: RecordMovementBody['kind']; amountCents: number }> {
  const { data, error } = await service.rpc('record_cash_movement', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_shift_id: shiftId,
    p_kind: body.kind,
    p_amount_cents: body.amountCents,
    p_reason: body.reason,
  });
  throwIfError(error);
  const r = data as {
    movementId: string;
    kind: RecordMovementBody['kind'];
    amountCents: number | string;
  };
  return { movementId: r.movementId, kind: r.kind, amountCents: Number(r.amountCents) };
}

export async function rpcReviewShift(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  shiftId: string,
  note: string | undefined,
): Promise<ReviewResultDto> {
  const { data, error } = await service.rpc('review_shift', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_shift_id: shiftId,
    p_note: note ?? null,
  });
  throwIfError(error);
  const r = data as { shiftId: string; ownShift: boolean };
  return { shiftId: r.shiftId, ownShift: Boolean(r.ownShift) };
}

export interface RawShiftTotals {
  saleCount: number | string;
  salesTotalCents: number | string;
  cashSalesCents: number | string;
  cardSalesCents: number | string;
  refundCount: number | string;
  refundsPaidOutCents: number | string;
  cashRefundsCents: number | string;
  cardRefundsCents: number | string;
  movementCount: number | string;
  cashInCents: number | string;
  cashOutCents: number | string;
  expectedCashCents: number | string;
}

export async function rpcShiftTotals(
  service: SupabaseClient,
  businessId: string,
  shiftId: string,
): Promise<RawShiftTotals> {
  const { data, error } = await service.rpc('shift_totals', {
    p_business_id: businessId,
    p_shift_id: shiftId,
  });
  throwIfError(error);
  return data as RawShiftTotals;
}
