import { z } from 'zod';

/**
 * Customers are optional on a sale. A customer needs only a name; everything else is
 * optional (data minimisation). Phones are normalised before they are stored.
 */

const text = (max: number) => z.string().trim().min(1).max(max);

/** "082 555 0142", "(082) 555-0142" and "+27 82 555 0142" become digits with an optional leading +. */
export function normalisePhone(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

const phone = z
  .string()
  .trim()
  .max(30)
  .transform(normalisePhone)
  .refine(
    (value) => /^\+?[0-9]{7,15}$/.test(value),
    'Enter a phone number, for example 082 555 0142',
  );

export const createCustomerBody = z
  .object({
    name: text(120),
    phone: phone.optional(),
    /** Only people who manage customers can read or set the fields below. */
    email: z.string().trim().max(254).pipe(z.email()).optional(),
    vatNumber: z.string().trim().min(4).max(20).optional(),
    address: text(300).optional(),
    notes: text(1000).optional(),
    marketingConsent: z.boolean().optional(),
  })
  .strict();

/** A field set to `null` is cleared. `version` guards against two people editing at once. */
export const updateCustomerBody = z
  .object({
    version: z.number().int().min(1),
    name: text(120).optional(),
    phone: phone.nullable().optional(),
    email: z.string().trim().max(254).pipe(z.email()).nullable().optional(),
    vatNumber: z.string().trim().min(4).max(20).nullable().optional(),
    address: text(300).nullable().optional(),
    notes: text(1000).nullable().optional(),
    marketingConsent: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 1, 'Provide at least one field to update');

export const listCustomersQuery = z
  .object({
    /** Part of the name, or part of a phone number. */
    query: z.string().trim().max(80).optional(),
    status: z.enum(['active', 'archived', 'all']).default('active'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const customerHistoryQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const customerParams = z.object({ customerId: z.uuid() }).strict();

export type CreateCustomerBody = z.infer<typeof createCustomerBody>;
export type UpdateCustomerBody = z.infer<typeof updateCustomerBody>;
export type ListCustomersQuery = z.infer<typeof listCustomersQuery>;
export type CustomerHistoryQuery = z.infer<typeof customerHistoryQuery>;

/** What everyone who sells may see. */
export interface CustomerDto {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
  anonymised: boolean;
  /** In the loyalty programme (joined with their consent). */
  loyaltyEnrolled: boolean;
  loyaltyPoints: number;
  createdAt: string;
}

/** Everything, for people who manage customers. The extra fields are null for others. */
export interface CustomerDetailDto extends CustomerDto {
  version: number;
  email: string | null;
  vatNumber: string | null;
  address: string | null;
  notes: string | null;
  marketingConsent: boolean;
  marketingConsentAt: string | null;
  summary: CustomerSummaryDto | null;
}

export interface CustomerSummaryDto {
  visits: number;
  spentCents: number;
  refundedCents: number;
  lastVisitAt: string | null;
}

export interface CustomerListDto {
  items: CustomerDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CustomerPurchaseDto {
  saleId: string;
  invoiceNumber: string;
  branch: { id: string; name: string };
  createdAt: string;
  itemCount: number;
  totalCents: number;
}

export interface CustomerHistoryDto {
  items: CustomerPurchaseDto[];
  total: number;
  page: number;
  pageSize: number;
}
