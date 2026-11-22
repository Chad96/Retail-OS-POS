import { z } from 'zod';
import { MAX_MONEY_CENTS } from '../../core/money/vat.js';

const money = z.number().int().min(0).max(MAX_MONEY_CENTS);
const sku = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._/-]{1,40}$/, 'Use letters, numbers and . _ / - (up to 40 characters)');
const barcode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{3,64}$/, 'Use 3-64 letters, numbers or . _ -');
const barcodeList = z
  .array(barcode)
  .max(20)
  .refine((codes) => new Set(codes).size === codes.length, 'The same barcode is listed twice');
const unit = z.enum(['each', 'kg', 'g', 'l', 'ml', 'm', 'box', 'pack']);
const name = z.string().trim().min(1).max(160);

export const listProductsQuery = z
  .object({
    query: z.string().trim().max(100).optional(),
    categoryId: z.uuid().optional(),
    status: z.enum(['active', 'archived', 'all']).default('active'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const createProductBody = z
  .object({
    name,
    description: z.string().trim().max(2000).optional(),
    categoryId: z.uuid().nullable().optional(),
    taxCategoryId: z.uuid(),
    unit: unit.default('each'),
    trackStock: z.boolean().default(true),
    sku,
    variantName: z.string().trim().max(80).default(''),
    sellingPriceCents: money,
    costPriceCents: money.default(0),
    barcodes: barcodeList.default([]),
  })
  .strict();

export const updateProductBody = z
  .object({
    name: name.optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    categoryId: z.uuid().nullable().optional(),
    taxCategoryId: z.uuid().optional(),
    unit: unit.optional(),
    trackStock: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const addVariantBody = z
  .object({
    name: z.string().trim().max(80).default(''),
    sku,
    sellingPriceCents: money,
    costPriceCents: money.default(0),
    barcodes: barcodeList.default([]),
  })
  .strict();

export const updateVariantBody = z
  .object({
    name: z.string().trim().max(80).optional(),
    sku: sku.optional(),
    sellingPriceCents: money.optional(),
    costPriceCents: money.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const addBarcodeBody = z.object({ code: barcode }).strict();
export const lookupQuery = z.object({ code: z.string().trim().min(1).max(64) }).strict();

export const productParams = z.object({ productId: z.uuid() });
export const variantParams = z.object({ variantId: z.uuid() });
export const barcodeParams = z.object({ barcodeId: z.uuid() });

export type ListProductsQuery = z.infer<typeof listProductsQuery>;
export type CreateProductBody = z.infer<typeof createProductBody>;
export type UpdateProductBody = z.infer<typeof updateProductBody>;
export type AddVariantBody = z.infer<typeof addVariantBody>;
export type UpdateVariantBody = z.infer<typeof updateVariantBody>;

export interface TaxCategoryRef {
  id: string;
  name: string;
  treatment: 'standard' | 'zero_rated' | 'exempt';
  currentRateBps: number | null;
}

export interface VatDto {
  rateBps: number | null;
  /** The VAT contained in the (VAT-inclusive) selling price. */
  amountCents: number;
  /** The selling price without VAT. */
  exclusiveCents: number;
}

export interface VariantDto {
  id: string;
  name: string;
  sku: string;
  sellingPriceCents: number;
  /** Null when the caller is not allowed to see cost prices. */
  costPriceCents: number | null;
  isDefault: boolean;
  isActive: boolean;
  barcodes: Array<{ id: string; code: string }>;
  vat: VatDto;
}

export interface ProductSummaryDto {
  id: string;
  name: string;
  /** A short-lived link to the product's picture, or null if it has none. */
  imageUrl: string | null;
  category: { id: string; name: string } | null;
  taxCategory: { id: string; name: string };
  unit: string;
  trackStock: boolean;
  isActive: boolean;
  variantCount: number;
  defaultVariant: {
    id: string;
    sku: string;
    sellingPriceCents: number;
    costPriceCents: number | null;
  } | null;
  /** Lowest and highest selling price across active variants. */
  priceFromCents: number | null;
  priceToCents: number | null;
}

export interface ProductListDto {
  items: ProductSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ProductDetailDto {
  id: string;
  name: string;
  /** A short-lived link to the product's picture, or null if it has none. */
  imageUrl: string | null;
  description: string | null;
  category: { id: string; name: string } | null;
  taxCategory: TaxCategoryRef;
  unit: string;
  trackStock: boolean;
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  variants: VariantDto[];
}

export interface VariantLookupDto {
  variant: VariantDto;
  product: {
    id: string;
    name: string;
    isActive: boolean;
    unit: string;
    trackStock: boolean;
    taxCategory: TaxCategoryRef;
  };
}
