import { z } from 'zod';

const name = z.string().trim().min(2).max(120);
const code = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{2,12}$/, 'Use 2-12 letters, numbers or dashes');
const address = z.string().trim().max(300);
const phone = z.string().trim().max(30);

export const createBranchBody = z
  .object({ name, code, address: address.optional(), phone: phone.optional() })
  .strict();

export const updateBranchBody = z
  .object({
    name: name.optional(),
    address: address.nullable().optional(),
    phone: phone.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const branchParams = z.object({ branchId: z.uuid() });

export type CreateBranchBody = z.infer<typeof createBranchBody>;
export type UpdateBranchBody = z.infer<typeof updateBranchBody>;

export interface BranchDto {
  id: string;
  name: string;
  code: string;
  address: string | null;
  phone: string | null;
  isActive: boolean;
}
