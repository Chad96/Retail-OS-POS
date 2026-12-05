import { z } from 'zod';

/**
 * Registers (tills) and the shifts worked on them. The cash figures a person
 * enters are what they COUNTED; what SHOULD be in the drawer is worked out by
 * the database from the sales and refunds tied to the shift, and the browser
 * never names a shift, a total or an expected amount. Unknown fields are
 * rejected, so a tampered request fails loudly instead of being half obeyed.
 */

const cents = z.number().int().min(0).max(9_999_999_999);

export const createRegisterBody = z
  .object({
    branchId: z.uuid(),
    name: z.string().trim().min(2).max(60),
    /** A difference beyond this when closing is flagged for a manager to review. */
    varianceLimitCents: cents.optional(),
    /** Money leaving the drawer above this needs a manager to record it. */
    payoutLimitCents: cents.optional(),
  })
  .strict();

export const updateRegisterBody = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    isActive: z.boolean().optional(),
    varianceLimitCents: cents.optional(),
    payoutLimitCents: cents.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const openShiftBody = z
  .object({
    registerId: z.uuid(),
    /** The cash counted into the drawer to start with (0 if it is empty). */
    openingFloatCents: cents,
  })
  .strict();

export const closeShiftBody = z
  .object({
    /** The cash counted in the drawer now. */
    countedCents: cents,
    /** Required when the count differs from what was expected. */
    reason: z.string().trim().min(1).max(200).optional(),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const recordMovementBody = z
  .object({
    /** cash_in: added to the drawer. cash_out: taken out (a safe drop). payout: paid out for an expense. */
    kind: z.enum(['cash_in', 'cash_out', 'payout']),
    amountCents: z.number().int().min(1).max(9_999_999_999),
    /** Always required: every movement of cash says why. */
    reason: z.string().trim().min(1, 'Give a reason').max(200),
  })
  .strict();

export const reviewShiftBody = z
  .object({ note: z.string().trim().min(1).max(500).optional() })
  .strict();

export const listRegistersQuery = z.object({ branchId: z.uuid() }).strict();
export const currentShiftQuery = z.object({ branchId: z.uuid() }).strict();
export const listShiftsQuery = z
  .object({
    branchId: z.uuid(),
    status: z.enum(['open', 'closed']).optional(),
    /** Only closed shifts a manager still has to review. */
    needsReview: z.enum(['true']).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const registerParams = z.object({ registerId: z.uuid() }).strict();
export const shiftParams = z.object({ shiftId: z.uuid() }).strict();

export type CreateRegisterBody = z.infer<typeof createRegisterBody>;
export type UpdateRegisterBody = z.infer<typeof updateRegisterBody>;
export type OpenShiftBody = z.infer<typeof openShiftBody>;
export type CloseShiftBody = z.infer<typeof closeShiftBody>;
export type RecordMovementBody = z.infer<typeof recordMovementBody>;
export type ReviewShiftBody = z.infer<typeof reviewShiftBody>;
export type ListShiftsQuery = z.infer<typeof listShiftsQuery>;

export interface RegisterDto {
  id: string;
  branchId: string;
  name: string;
  isActive: boolean;
  varianceLimitCents: number;
  payoutLimitCents: number;
  /** Who has it open right now, if anyone. */
  openShift: { id: string; openedByName: string | null; openedAt: string } | null;
}

export interface ShiftDto {
  id: string;
  register: { id: string; name: string };
  branch: { id: string; name: string };
  openedByName: string | null;
  openedAt: string;
  status: 'open' | 'closed';
  openingFloatCents: number;
  closedByName: string | null;
  closedAt: string | null;
  countedCents: number | null;
  /**
   * Null while the shift is open and the caller cannot manage registers: a
   * cashier counts the drawer BEFORE seeing what was expected.
   */
  expectedCents: number | null;
  varianceCents: number | null;
  reviewRequired: boolean;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface ShiftListDto {
  items: ShiftDto[];
  total: number;
  page: number;
  pageSize: number;
}

/** The shift's money. The cash breakdown is hidden from a cashier while the shift is open. */
export interface ShiftTotalsDto {
  saleCount: number;
  salesTotalCents: number;
  refundCount: number;
  cashSalesCents: number | null;
  cardSalesCents: number | null;
  refundsPaidOutCents: number | null;
  cashRefundsCents: number | null;
  cardRefundsCents: number | null;
  /** Cash added to and taken out of the drawer; the person recorded these, so they stay visible. */
  cashInCents: number;
  cashOutCents: number;
  expectedCashCents: number | null;
}

export interface CashMovementDto {
  id: string;
  kind: 'cash_in' | 'cash_out' | 'payout';
  amountCents: number;
  reason: string;
  recordedByName: string | null;
  /** Who authorised it: a manager, or null for a cashier's movement within the limit. */
  approvedByName: string | null;
  createdAt: string;
}

export interface ShiftDetailDto extends ShiftDto {
  varianceReason: string | null;
  closingNote: string | null;
  totals: ShiftTotalsDto;
  movements: CashMovementDto[];
  /** Who it belongs to, for the top of a printed report. */
  header: {
    businessName: string;
    vatNumber: string | null;
    branchAddress: string | null;
    branchPhone: string | null;
    timezone: string;
  };
}

export interface RecordMovementResultDto {
  movementId: string;
  kind: 'cash_in' | 'cash_out' | 'payout';
  amountCents: number;
}

export interface ReviewResultDto {
  shiftId: string;
  /** True when the reviewer worked the shift themselves (recorded, not forbidden). */
  ownShift: boolean;
}

export interface CurrentShiftDto {
  /** True when this branch has an active register, so selling needs an open shift. */
  required: boolean;
  /** The caller's own open shift at this branch, if any. */
  shift: ShiftDto | null;
}

export interface CloseShiftResultDto {
  shiftId: string;
  countedCents: number;
  expectedCents: number;
  varianceCents: number;
  reviewRequired: boolean;
  forced: boolean;
}
