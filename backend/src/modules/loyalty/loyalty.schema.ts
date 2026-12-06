import { z } from 'zod';

/**
 * Loyalty points and rewards. Points are earned on what a customer actually paid and
 * spent on rewards; every balance change is a ledger row. Nothing here accepts a
 * balance or a discount amount from the browser except a manager's reasoned adjustment
 * and the reward definitions themselves.
 */

export const updateLoyaltySettingsBody = z
  .object({
    enabled: z.boolean(),
    /** Points earned per R1 spent, excluding VAT and after discounts. */
    pointsPerRand: z.number().int().min(1).max(100),
  })
  .strict();

const rewardFields = {
  name: z.string().trim().min(1).max(60),
  pointsCost: z.number().int().min(1).max(1_000_000),
  /** A fixed amount off the whole sale, in cents (VAT-inclusive, like any sale discount). */
  discountCents: z.number().int().min(1).max(99_999_999),
};

export const createRewardBody = z.object(rewardFields).strict();
export const updateRewardBody = z
  .object({
    name: rewardFields.name.optional(),
    pointsCost: rewardFields.pointsCost.optional(),
    discountCents: rewardFields.discountCents.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

/** Joining is a recorded consent: the box must be ticked. */
export const enrolBody = z.object({ consent: z.literal(true) }).strict();

export const adjustBody = z
  .object({
    points: z
      .number()
      .int()
      .min(-1_000_000)
      .max(1_000_000)
      .refine((n) => n !== 0, 'Enter a number of points other than zero'),
    reason: z.string().trim().min(1, 'Say why you are adjusting the points').max(200),
  })
  .strict();

export const ledgerQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const rewardParams = z.object({ rewardId: z.uuid() }).strict();

export type UpdateLoyaltySettingsBody = z.infer<typeof updateLoyaltySettingsBody>;
export type CreateRewardBody = z.infer<typeof createRewardBody>;
export type UpdateRewardBody = z.infer<typeof updateRewardBody>;
export type AdjustBody = z.infer<typeof adjustBody>;
export type LedgerQuery = z.infer<typeof ledgerQuery>;

export interface RewardDto {
  id: string;
  name: string;
  pointsCost: number;
  discountCents: number;
  isActive: boolean;
}

export interface LoyaltyDto {
  enabled: boolean;
  pointsPerRand: number;
  /** Everyone sees the active rewards; inactive ones are only listed for managers. */
  rewards: RewardDto[];
}

export interface LedgerItemDto {
  id: string;
  points: number;
  reason: 'earn' | 'redeem' | 'refund' | 'adjustment';
  note: string | null;
  invoiceNumber: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface LedgerDto {
  items: LedgerItemDto[];
  total: number;
  page: number;
  pageSize: number;
}
