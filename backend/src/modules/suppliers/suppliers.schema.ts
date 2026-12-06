import { z } from 'zod';

/** A supplier the business buys from. Archived suppliers keep their history but cannot be ordered from. */

const text = (max: number) => z.string().trim().min(1).max(max);

export const createSupplierBody = z
  .object({
    name: z.string().trim().min(2).max(120),
    contactName: text(120).optional(),
    phone: text(30).optional(),
    email: z.string().trim().max(254).pipe(z.email()).optional(),
    vatNumber: z.string().trim().min(4).max(20).optional(),
    /** Free text, for example "30 days from invoice". */
    paymentTerms: text(100).optional(),
    notes: text(1000).optional(),
  })
  .strict();

/** A field set to `null` is cleared. */
export const updateSupplierBody = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    contactName: text(120).nullable().optional(),
    phone: text(30).nullable().optional(),
    email: z.string().trim().max(254).pipe(z.email()).nullable().optional(),
    vatNumber: z.string().trim().min(4).max(20).nullable().optional(),
    paymentTerms: text(100).nullable().optional(),
    notes: text(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const listSuppliersQuery = z
  .object({
    /** Part of the supplier's name or contact. */
    query: z.string().trim().max(80).optional(),
    status: z.enum(['active', 'archived', 'all']).default('active'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const supplierParams = z.object({ supplierId: z.uuid() }).strict();

export type CreateSupplierBody = z.infer<typeof createSupplierBody>;
export type UpdateSupplierBody = z.infer<typeof updateSupplierBody>;
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuery>;

export interface SupplierDto {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  vatNumber: string | null;
  paymentTerms: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface SupplierListDto {
  items: SupplierDto[];
  total: number;
  page: number;
  pageSize: number;
}
