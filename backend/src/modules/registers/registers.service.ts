import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { recordAudit } from '../../core/audit/audit.js';
import { ConflictError, NotFoundError } from '../../core/errors/app-error.js';
import { loadBranchNames, loadReceiptHeader } from '../sales/sales.repository.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  branchHasActiveRegister,
  insertRegister,
  loadMovements,
  loadMyOpenShift,
  loadOpenShiftsForRegisters,
  loadRegister,
  loadRegisters,
  loadShift,
  loadShifts,
  loadStaffNames,
  patchRegister,
  rpcCloseShift,
  rpcOpenShift,
  rpcRecordMovement,
  rpcReviewShift,
  rpcShiftTotals,
  type RegisterRow,
  type ShiftRow,
} from './registers.repository.js';
import type {
  CloseShiftBody,
  CloseShiftResultDto,
  CreateRegisterBody,
  CurrentShiftDto,
  ListShiftsQuery,
  OpenShiftBody,
  RecordMovementBody,
  RecordMovementResultDto,
  RegisterDto,
  ReviewResultDto,
  ShiftDetailDto,
  ShiftDto,
  ShiftListDto,
  UpdateRegisterBody,
} from './registers.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const num = (value: number | string): number => Number(value);
const numOrNull = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

/** Whether the caller may see what SHOULD be in a drawer that is still open. */
const canSeeExpected = (business: BusinessContext): boolean =>
  business.permissions.has('registers.manage');

async function branchMustBeVisible(db: Db, business: BusinessContext, branchId: string) {
  // A branch the caller cannot use looks the same as one that does not exist.
  if (!(await branchIsVisible(db.userDb, business.businessId, branchId))) {
    throw new NotFoundError('Branch not found');
  }
}

function toShiftDto(
  row: ShiftRow,
  context: {
    registers: Map<string, string>;
    branches: Map<string, string>;
    people: Map<string, string>;
    showExpected: boolean;
  },
): ShiftDto {
  // Blind count: until a shift is closed, a cashier is not told what was expected.
  const reveal = row.status === 'closed' || context.showExpected;
  return {
    id: row.id,
    register: { id: row.register_id, name: context.registers.get(row.register_id) ?? '' },
    branch: { id: row.branch_id, name: context.branches.get(row.branch_id) ?? '' },
    openedByName: context.people.get(row.opened_by) ?? null,
    openedAt: row.opened_at,
    status: row.status,
    openingFloatCents: num(row.opening_float_cents),
    closedByName: row.closed_by ? (context.people.get(row.closed_by) ?? null) : null,
    closedAt: row.closed_at,
    countedCents: numOrNull(row.counted_cents),
    expectedCents: reveal ? numOrNull(row.expected_cents) : null,
    varianceCents: reveal ? numOrNull(row.variance_cents) : null,
    reviewRequired: row.review_required,
    reviewedByName: row.reviewed_by ? (context.people.get(row.reviewed_by) ?? null) : null,
    reviewedAt: row.reviewed_at,
    reviewNote: row.review_note,
  };
}

/** Register and branch and people names for a set of shifts. */
async function shiftContext(db: Db, business: BusinessContext, rows: ShiftRow[]) {
  const registerIds = [...new Set(rows.map((r) => r.register_id))];
  const [registerRows, branches, people] = await Promise.all([
    Promise.all(registerIds.map((id) => loadRegister(db.userDb, business.businessId, id))),
    loadBranchNames(db.service, business.businessId, [...new Set(rows.map((r) => r.branch_id))]),
    loadStaffNames(db.service, [
      ...new Set(
        rows.flatMap((r) => [
          r.opened_by,
          ...(r.closed_by ? [r.closed_by] : []),
          ...(r.reviewed_by ? [r.reviewed_by] : []),
        ]),
      ),
    ]),
  ]);
  const registers = new Map<string, string>();
  for (const register of registerRows) if (register) registers.set(register.id, register.name);
  return { registers, branches, people, showExpected: canSeeExpected(business) };
}

function toRegisterDto(
  row: RegisterRow,
  openShift: ShiftRow | undefined,
  people: Map<string, string>,
): RegisterDto {
  return {
    id: row.id,
    branchId: row.branch_id,
    name: row.name,
    isActive: row.is_active,
    varianceLimitCents: num(row.variance_limit_cents),
    payoutLimitCents: num(row.payout_limit_cents),
    openShift: openShift
      ? {
          id: openShift.id,
          openedByName: people.get(openShift.opened_by) ?? null,
          openedAt: openShift.opened_at,
        }
      : null,
  };
}

export async function listRegisters(
  db: Db,
  business: BusinessContext,
  branchId: string,
): Promise<RegisterDto[]> {
  await branchMustBeVisible(db, business, branchId);
  const rows = await loadRegisters(db.userDb, business.businessId, branchId);
  const open = await loadOpenShiftsForRegisters(
    db.service,
    business.businessId,
    rows.map((r) => r.id),
  );
  const people = await loadStaffNames(db.service, [...new Set(open.map((s) => s.opened_by))]);
  const byRegister = new Map(open.map((s) => [s.register_id, s]));
  return rows.map((row) => toRegisterDto(row, byRegister.get(row.id), people));
}

export async function createRegister(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateRegisterBody,
): Promise<RegisterDto> {
  await branchMustBeVisible(db, business, body.branchId);
  const row = await insertRegister(db.service, business.businessId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'register.created',
    entityType: 'register',
    entityId: row.id,
    metadata: { branchId: body.branchId, name: body.name },
  });
  return toRegisterDto(row, undefined, new Map());
}

export async function updateRegister(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  registerId: string,
  body: UpdateRegisterBody,
): Promise<void> {
  const register = await loadRegister(db.userDb, business.businessId, registerId);
  if (!register) throw new NotFoundError('Register not found');
  if (body.isActive === false) {
    const open = await loadOpenShiftsForRegisters(db.service, business.businessId, [registerId]);
    if (open.length > 0) {
      throw new ConflictError('This register is open. Close it before switching it off.');
    }
  }
  await patchRegister(db.service, business.businessId, registerId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'register.updated',
    entityType: 'register',
    entityId: registerId,
    metadata: { changed: Object.keys(body) },
  });
}

/**
 * The caller's own open shift at a branch, and whether selling there needs one
 * (it does when the branch has an active register).
 */
export async function getCurrentShift(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  branchId: string,
): Promise<CurrentShiftDto> {
  await branchMustBeVisible(db, business, branchId);
  const [required, mine] = await Promise.all([
    branchHasActiveRegister(db.service, business.businessId, branchId),
    loadMyOpenShift(db.userDb, business.businessId, branchId, actorUserId),
  ]);
  if (!mine) return { required, shift: null };
  const context = await shiftContext(db, business, [mine]);
  return { required, shift: toShiftDto(mine, context) };
}

export async function openShift(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: OpenShiftBody,
): Promise<ShiftDto> {
  const { shiftId } = await rpcOpenShift(db.service, actorUserId, business.businessId, body);
  const row = await loadShift(db.userDb, business.businessId, shiftId);
  if (!row) throw new NotFoundError('Shift not found');
  return toShiftDto(row, await shiftContext(db, business, [row]));
}

export function closeShift(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  shiftId: string,
  body: CloseShiftBody,
): Promise<CloseShiftResultDto> {
  return rpcCloseShift(db.service, actorUserId, business.businessId, shiftId, body);
}

export async function listShifts(
  db: Db,
  business: BusinessContext,
  query: ListShiftsQuery,
): Promise<ShiftListDto> {
  await branchMustBeVisible(db, business, query.branchId);
  const { rows, total } = await loadShifts(db.userDb, business.businessId, query);
  const context = await shiftContext(db, business, rows);
  return {
    items: rows.map((row) => toShiftDto(row, context)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getShift(
  db: Db,
  business: BusinessContext,
  shiftId: string,
): Promise<ShiftDetailDto> {
  const row = await loadShift(db.userDb, business.businessId, shiftId);
  if (!row) throw new NotFoundError('Shift not found');
  const [context, totals, movementRows, header] = await Promise.all([
    shiftContext(db, business, [row]),
    rpcShiftTotals(db.service, business.businessId, shiftId),
    loadMovements(db.userDb, business.businessId, shiftId),
    loadReceiptHeader(db.service, business.businessId, row.branch_id),
  ]);
  const movementPeople = await loadStaffNames(db.service, [
    ...new Set(
      movementRows.flatMap((m) => [m.recorded_by, ...(m.approved_by ? [m.approved_by] : [])]),
    ),
  ]);
  const reveal = row.status === 'closed' || context.showExpected;
  return {
    ...toShiftDto(row, context),
    header,
    movements: movementRows.map((m) => ({
      id: m.id,
      kind: m.kind,
      amountCents: num(m.amount_cents),
      reason: m.reason,
      recordedByName: movementPeople.get(m.recorded_by) ?? null,
      approvedByName: m.approved_by ? (movementPeople.get(m.approved_by) ?? null) : null,
      createdAt: m.created_at,
    })),
    varianceReason: row.variance_reason,
    closingNote: row.closing_note,
    totals: {
      saleCount: num(totals.saleCount),
      salesTotalCents: num(totals.salesTotalCents),
      refundCount: num(totals.refundCount),
      // The cash breakdown would let a cashier work out the expected amount, so it
      // stays hidden until they have counted and closed.
      cashSalesCents: reveal ? num(totals.cashSalesCents) : null,
      cardSalesCents: reveal ? num(totals.cardSalesCents) : null,
      refundsPaidOutCents: reveal ? num(totals.refundsPaidOutCents) : null,
      cashRefundsCents: reveal ? num(totals.cashRefundsCents) : null,
      cardRefundsCents: reveal ? num(totals.cardRefundsCents) : null,
      cashInCents: num(totals.cashInCents),
      cashOutCents: num(totals.cashOutCents),
      expectedCashCents: reveal ? num(totals.expectedCashCents) : null,
    },
  };
}

/** Records cash in, cash out or a payout on an open shift. The database applies the limits. */
export function recordMovement(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  shiftId: string,
  body: RecordMovementBody,
): Promise<RecordMovementResultDto> {
  return rpcRecordMovement(db.service, actorUserId, business.businessId, shiftId, body);
}

/** A manager records that they have looked at a close the database flagged. */
export function reviewShift(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  shiftId: string,
  note: string | undefined,
): Promise<ReviewResultDto> {
  return rpcReviewShift(db.service, actorUserId, business.businessId, shiftId, note);
}
