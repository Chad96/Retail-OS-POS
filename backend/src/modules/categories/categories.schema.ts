import { z } from 'zod';

const name = z.string().trim().min(1).max(60);

export const createCategoryBody = z.object({ name }).strict();

export const updateCategoryBody = z
  .object({ name: name.optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const listCategoriesQuery = z
  .object({ includeArchived: z.enum(['true', 'false']).default('false') })
  .strict();

export const categoryParams = z.object({ categoryId: z.uuid() });

export interface CategoryDto {
  id: string;
  name: string;
  isActive: boolean;
}
