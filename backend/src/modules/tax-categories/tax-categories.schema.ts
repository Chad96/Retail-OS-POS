import { z } from 'zod';

const rateBps = z.number().int().min(0).max(10_000);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

export const createTaxCategoryBody = z
  .object({
    name: z.string().trim().min(2).max(60),
    treatment: z.enum(['standard', 'zero_rated', 'exempt']),
    rateBps,
    effectiveFrom: isoDate.optional(),
  })
  .strict();

export const addRateBody = z.object({ rateBps, effectiveFrom: isoDate }).strict();

export const taxCategoryParams = z.object({ taxCategoryId: z.uuid() });

export interface TaxRateDto {
  rateBps: number;
  effectiveFrom: string;
}

export interface TaxCategoryDto {
  id: string;
  name: string;
  treatment: 'standard' | 'zero_rated' | 'exempt';
  isActive: boolean;
  /** The rate in force today in the business's time zone; null if none has started. */
  currentRateBps: number | null;
  /** Every dated rate, oldest first. */
  rates: TaxRateDto[];
}

export type CreateTaxCategoryBody = z.infer<typeof createTaxCategoryBody>;
export type AddRateBody = z.infer<typeof addRateBody>;
