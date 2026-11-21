import { z } from 'zod';

const vatNumber = z.string().trim().min(4).max(20);

export const createBusinessBody = z
  .object({
    name: z.string().trim().min(2).max(120),
    vatNumber: vatNumber.optional(),
    branchName: z.string().trim().min(2).max(120),
    branchCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{2,12}$/, 'Use 2-12 letters, numbers or dashes'),
  })
  .strict();

export const updateBusinessBody = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    vatNumber: vatNumber.nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export type CreateBusinessBody = z.infer<typeof createBusinessBody>;
export type UpdateBusinessBody = z.infer<typeof updateBusinessBody>;

export interface BusinessDto {
  id: string;
  name: string;
  vatNumber: string | null;
  currencyCode: string;
  timezone: string;
}
