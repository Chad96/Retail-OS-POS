import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import type { AddVariantBody, CreateProductBody, ListProductsQuery } from './products.schema.js';

export interface ProductRow {
  id: string;
  name: string;
  description: string | null;
  category_id: string | null;
  tax_category_id: string;
  image_path: string | null;
  unit: string;
  track_stock: boolean;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface VariantRow {
  id: string;
  product_id: string;
  name: string;
  sku: string;
  selling_price_cents: number;
  is_default: boolean;
  is_active: boolean;
}

export interface BarcodeRow {
  id: string;
  variant_id: string;
  code: string;
}

const PRODUCT_COLUMNS =
  'id, name, description, category_id, tax_category_id, image_path, unit, track_stock, is_active, version, created_at, updated_at';
const VARIANT_COLUMNS = 'id, product_id, name, sku, selling_price_cents, is_default, is_active';

/** Escapes LIKE wildcards so a user's text is matched literally. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);

// ---- Reads (through the caller's client: Row Level Security applies) --------

/** One page of matching product ids, in name order, plus the exact total. */
export async function searchProducts(
  userDb: SupabaseClient,
  businessId: string,
  query: ListProductsQuery,
): Promise<{ ids: string[]; total: number }> {
  const call = (offset: number, limit: number) =>
    userDb.rpc('search_products', {
      p_business_id: businessId,
      p_query: query.query ?? null,
      p_category_id: query.categoryId ?? null,
      p_status: query.status,
      p_limit: limit,
      p_offset: offset,
    });

  const { data, error } = await call((query.page - 1) * query.pageSize, query.pageSize);
  throwIfError(error);
  const rows = (data ?? []) as Array<{ product_id: string; total_count: number | string }>;
  if (rows.length > 0) {
    return { ids: rows.map((r) => r.product_id), total: Number(rows[0]?.total_count ?? 0) };
  }

  // An empty page past the end still needs the real total.
  if (query.page > 1) {
    const first = await call(0, 1);
    throwIfError(first.error);
    const firstRows = (first.data ?? []) as Array<{ total_count: number | string }>;
    return { ids: [], total: Number(firstRows[0]?.total_count ?? 0) };
  }
  return { ids: [], total: 0 };
}

export async function loadProducts(
  userDb: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<ProductRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await userDb
    .from('products')
    .select(PRODUCT_COLUMNS)
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  const byId = new Map(((data ?? []) as ProductRow[]).map((row) => [row.id, row]));
  // Keep the order the search returned.
  return ids.map((id) => byId.get(id)).filter((row): row is ProductRow => row !== undefined);
}

export async function loadProduct(
  userDb: SupabaseClient,
  businessId: string,
  productId: string,
): Promise<ProductRow> {
  const [row] = await loadProducts(userDb, businessId, [productId]);
  if (!row) {
    throw new NotFoundError('Product not found');
  }
  return row;
}

export async function loadVariants(
  userDb: SupabaseClient,
  businessId: string,
  productIds: string[],
): Promise<VariantRow[]> {
  if (productIds.length === 0) return [];
  const { data, error } = await userDb
    .from('product_variants')
    .select(VARIANT_COLUMNS)
    .eq('business_id', businessId)
    .in('product_id', productIds)
    .order('is_default', { ascending: false })
    .order('created_at');
  throwIfError(error);
  return (data ?? []) as VariantRow[];
}

export async function loadBarcodes(
  userDb: SupabaseClient,
  businessId: string,
  variantIds: string[],
): Promise<BarcodeRow[]> {
  if (variantIds.length === 0) return [];
  const { data, error } = await userDb
    .from('barcodes')
    .select('id, variant_id, code')
    .eq('business_id', businessId)
    .in('variant_id', variantIds)
    .order('created_at');
  throwIfError(error);
  return (data ?? []) as BarcodeRow[];
}

/** Empty for callers without the cost permission (a separate, stricter policy). */
export async function loadCosts(
  userDb: SupabaseClient,
  businessId: string,
  variantIds: string[],
): Promise<Map<string, number>> {
  if (variantIds.length === 0) return new Map();
  const { data, error } = await userDb
    .from('variant_costs')
    .select('variant_id, cost_price_cents')
    .eq('business_id', businessId)
    .in('variant_id', variantIds);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ variant_id: string; cost_price_cents: number }>).map((r) => [
      r.variant_id,
      Number(r.cost_price_cents),
    ]),
  );
}

export async function loadCategoryNames(
  userDb: SupabaseClient,
  businessId: string,
): Promise<Map<string, string>> {
  const { data, error } = await userDb
    .from('categories')
    .select('id, name')
    .eq('business_id', businessId);
  throwIfError(error);
  return new Map(((data ?? []) as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]));
}

/** Resolves a scanned code: a barcode first, then an exact (case-insensitive) SKU. */
export async function findVariantIdByCode(
  userDb: SupabaseClient,
  businessId: string,
  code: string,
): Promise<string | null> {
  const barcode = await userDb
    .from('barcodes')
    .select('variant_id')
    .eq('business_id', businessId)
    .eq('code', code)
    .maybeSingle();
  throwIfError(barcode.error);
  if (barcode.data) return (barcode.data as { variant_id: string }).variant_id;

  const sku = await userDb
    .from('product_variants')
    .select('id')
    .eq('business_id', businessId)
    .ilike('sku', escapeLike(code))
    .maybeSingle();
  throwIfError(sku.error);
  return sku.data ? (sku.data as { id: string }).id : null;
}

export async function loadVariantProductId(
  userDb: SupabaseClient,
  businessId: string,
  variantId: string,
): Promise<string> {
  const { data, error } = await userDb
    .from('product_variants')
    .select('product_id')
    .eq('business_id', businessId)
    .eq('id', variantId)
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Variant not found');
  }
  return (data as { product_id: string }).product_id;
}

// ---- Writes (service role, after the caller's permission was checked) --------

export async function rpcCreateProduct(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  body: CreateProductBody,
): Promise<{ productId: string; variantId: string }> {
  const { data, error } = await service.rpc('create_product', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_name: body.name,
    p_description: body.description ?? null,
    p_category_id: body.categoryId ?? null,
    p_tax_category_id: body.taxCategoryId,
    p_unit: body.unit,
    p_track_stock: body.trackStock,
    p_sku: body.sku,
    p_variant_name: body.variantName,
    p_selling_price_cents: body.sellingPriceCents,
    p_cost_price_cents: body.costPriceCents,
    p_barcodes: body.barcodes,
  });
  throwIfError(error);
  const result = data as { product_id: string; variant_id: string };
  return { productId: result.product_id, variantId: result.variant_id };
}

export async function rpcAddVariant(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  productId: string,
  body: AddVariantBody,
): Promise<string> {
  const { data, error } = await service.rpc('add_variant', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_product_id: productId,
    p_name: body.name,
    p_sku: body.sku,
    p_selling_price_cents: body.sellingPriceCents,
    p_cost_price_cents: body.costPriceCents,
    p_barcodes: body.barcodes,
  });
  throwIfError(error);
  return data as string;
}

export async function rpcUpdateProduct(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  productId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const { error } = await service.rpc('update_product', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_product_id: productId,
    p_patch: patch,
  });
  throwIfError(error);
}

export async function rpcUpdateVariant(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  variantId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const { error } = await service.rpc('update_variant', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_variant_id: variantId,
    p_patch: patch,
  });
  throwIfError(error);
}

export async function countBarcodes(
  service: SupabaseClient,
  businessId: string,
  variantId: string,
): Promise<number> {
  const { count, error } = await service
    .from('barcodes')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .eq('variant_id', variantId);
  throwIfError(error);
  return count ?? 0;
}

export async function insertBarcode(
  service: SupabaseClient,
  businessId: string,
  variantId: string,
  code: string,
): Promise<BarcodeRow> {
  const { data, error } = await service
    .from('barcodes')
    .insert({ business_id: businessId, variant_id: variantId, code })
    .select('id, variant_id, code')
    .single();
  throwIfError(error);
  return data as BarcodeRow;
}

/** Scoped by BOTH id and the verified business id. */
export async function deleteBarcode(
  service: SupabaseClient,
  businessId: string,
  barcodeId: string,
): Promise<BarcodeRow> {
  const { data, error } = await service
    .from('barcodes')
    .delete()
    .eq('id', barcodeId)
    .eq('business_id', businessId)
    .select('id, variant_id, code')
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Barcode not found');
  }
  return data as BarcodeRow;
}

/** Confirms a variant belongs to this business before changing its barcodes. */
export async function assertVariantInBusiness(
  service: SupabaseClient,
  businessId: string,
  variantId: string,
): Promise<void> {
  const { data, error } = await service
    .from('product_variants')
    .select('id')
    .eq('id', variantId)
    .eq('business_id', businessId)
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Variant not found');
  }
}
