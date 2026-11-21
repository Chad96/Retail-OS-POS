import { z } from 'zod';

const count = z
  .number()
  .finite()
  .refine((n) => n >= 0 && n <= 999_999_999, 'That count is out of range')
  .refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, 'Use at most 3 decimals');

export const startStocktakeBody = z
  .object({
    branchId: z.uuid(),
    name: z.string().trim().min(1).max(80),
    categoryId: z.uuid().nullable().optional(),
  })
  .strict();

/** `counted: null` clears a count. */
export const recordCountBody = z
  .object({ variantId: z.uuid(), counted: count.nullable() })
  .strict();

export const listStocktakesQuery = z
  .object({
    branchId: z.uuid(),
    status: z.enum(['all', 'counting', 'completed', 'cancelled']).default('all'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const stocktakeLinesQuery = z
  .object({
    query: z.string().trim().max(100).optional(),
    filter: z.enum(['all', 'uncounted', 'variance']).default('all'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const stocktakeParams = z.object({ stocktakeId: z.uuid() }).strict();

export type StartStocktakeBody = z.infer<typeof startStocktakeBody>;
export type RecordCountBody = z.infer<typeof recordCountBody>;
export type ListStocktakesQuery = z.infer<typeof listStocktakesQuery>;
export type StocktakeLinesQuery = z.infer<typeof stocktakeLinesQuery>;

export type StocktakeStatus = 'counting' | 'completed' | 'cancelled';

export interface StocktakeDto {
  id: string;
  branch: { id: string; name: string };
  name: string;
  category: { id: string; name: string } | null;
  status: StocktakeStatus;
  startedAt: string;
  startedByName: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
}

export interface StocktakeListDto {
  items: StocktakeDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StocktakeProgressDto {
  total: number;
  counted: number;
  withVariance: number;
}

export interface StocktakeDetailDto extends StocktakeDto {
  progress: StocktakeProgressDto;
}

export interface StocktakeLineDto {
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  unit: string;
  expected: number | null;
  counted: number | null;
  variance: number | null;
}

export interface StocktakeLinesDto {
  items: StocktakeLineDto[];
  total: number;
  page: number;
  pageSize: number;
}
