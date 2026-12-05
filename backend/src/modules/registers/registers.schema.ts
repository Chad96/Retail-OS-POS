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
  })
  .strict();

export const updateRegisterBody = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    isActive: z.boolean().optional(),
    varianceLimitCents: cents.optional(),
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

export const listRegistersQuery = z.object({ branchId: z.uuid() }).strict();
export const currentShiftQuery = z.object({ branchId: z.uuid() }).strict();
export const listShiftsQuery = z
  .object({
    branchId: z.uuid(),
    status: z.enum(['open', 'closed']).optional(),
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
export type ListShiftsQuery = z.infer<typeof listShiftsQuery>;

export interface RegisterDto {
  id: string;
  branchId: string;
  name: string;
  isActive: boolean;
  varianceLimitCents: number;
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
  expectedCashCents: number | null;
}

export interface ShiftDetailDto extends ShiftDto {
  varianceReason: string | null;
  closingNote: string | null;
  totals: ShiftTotalsDto;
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
