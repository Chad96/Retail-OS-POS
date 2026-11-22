import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAudit } from '../../core/audit/audit.js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { ConflictError, NotFoundError } from '../../core/errors/app-error.js';
import { signProductImages } from '../../core/storage/product-images.js';
import { vatPortionCents } from '../../core/money/vat.js';
import { listTaxCategories } from '../tax-categories/tax-categories.service.js';
import {
  assertVariantInBusiness,
  countBarcodes,
  deleteBarcode,
  findVariantIdByCode,
  insertBarcode,
  loadBarcodes,
  loadCategoryNames,
  loadCosts,
  loadProduct,
  loadProducts,
  loadVariantProductId,
  loadVariants,
  rpcAddVariant,
  rpcCreateProduct,
  rpcUpdateProduct,
  rpcUpdateVariant,
  searchProducts,
  type BarcodeRow,
  type ProductRow,
  type VariantRow,
} from './products.repository.js';
import type {
  AddVariantBody,
  CreateProductBody,
  ListProductsQuery,
  ProductDetailDto,
  ProductListDto,
  ProductSummaryDto,
  TaxCategoryRef,
  UpdateProductBody,
  UpdateVariantBody,
  VariantDto,
  VariantLookupDto,
} from './products.schema.js';

const MAX_BARCODES_PER_VARIANT = 20;

/** The two database handles every read needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const canSeeCosts = (business: BusinessContext) => business.permissions.has('products.view_costs');

// ---- Building DTOs ------------------------------------------------------------

function toVariantDto(
  variant: VariantRow,
  barcodes: BarcodeRow[],
  costs: Map<string, number> | null,
  rateBps: number | null,
): VariantDto {
  const price = Number(variant.selling_price_cents);
  const amountCents = rateBps === null ? 0 : vatPortionCents(price, rateBps);
  return {
    id: variant.id,
    name: variant.name,
    sku: variant.sku,
    sellingPriceCents: price,
    costPriceCents: costs ? (costs.get(variant.id) ?? 0) : null,
    isDefault: variant.is_default,
    isActive: variant.is_active,
    barcodes: barcodes
      .filter((b) => b.variant_id === variant.id)
      .map((b) => ({ id: b.id, code: b.code })),
    vat: { rateBps, amountCents, exclusiveCents: price - amountCents },
  };
}

async function buildDetail(
  db: Db,
  business: BusinessContext,
  product: ProductRow,
): Promise<ProductDetailDto> {
  const businessId = business.businessId;
  const [variants, categoryNames, taxCategories] = await Promise.all([
    loadVariants(db.userDb, businessId, [product.id]),
    loadCategoryNames(db.userDb, businessId),
    listTaxCategories(db.userDb, db.service, business),
  ]);
  const variantIds = variants.map((v) => v.id);
  const [barcodes, costs, images] = await Promise.all([
    loadBarcodes(db.userDb, businessId, variantIds),
    canSeeCosts(business) ? loadCosts(db.userDb, businessId, variantIds) : Promise.resolve(null),
    signProductImages(db.service, product.image_path ? [product.image_path] : []),
  ]);

  const tax = taxCategories.find((t) => t.id === product.tax_category_id);
  const taxCategory: TaxCategoryRef = {
    id: product.tax_category_id,
    name: tax?.name ?? '',
    treatment: tax?.treatment ?? 'standard',
    currentRateBps: tax?.currentRateBps ?? null,
  };

  return {
    id: product.id,
    name: product.name,
    imageUrl: product.image_path ? (images.get(product.image_path) ?? null) : null,
    description: product.description,
    category: product.category_id
      ? { id: product.category_id, name: categoryNames.get(product.category_id) ?? '' }
      : null,
    taxCategory,
    unit: product.unit,
    trackStock: product.track_stock,
    isActive: product.is_active,
    version: product.version,
    createdAt: product.created_at,
    updatedAt: product.updated_at,
    variants: variants.map((v) => toVariantDto(v, barcodes, costs, taxCategory.currentRateBps)),
  };
}

// ---- Reads --------------------------------------------------------------------

export async function listProducts(
  db: Db,
  business: BusinessContext,
  query: ListProductsQuery,
): Promise<ProductListDto> {
  const businessId = business.businessId;
  const { ids, total } = await searchProducts(db.userDb, businessId, query);
  const products = await loadProducts(db.userDb, businessId, ids);

  const [variants, categoryNames, taxCategories, images] = await Promise.all([
    loadVariants(db.userDb, businessId, ids),
    loadCategoryNames(db.userDb, businessId),
    listTaxCategories(db.userDb, db.service, business),
    signProductImages(
      db.service,
      products.flatMap((p) => (p.image_path ? [p.image_path] : [])),
    ),
  ]);
  const costs = canSeeCosts(business)
    ? await loadCosts(
        db.userDb,
        businessId,
        variants.map((v) => v.id),
      )
    : null;
  const taxNames = new Map(taxCategories.map((t) => [t.id, t.name]));

  const items: ProductSummaryDto[] = products.map((product) => {
    const own = variants.filter((v) => v.product_id === product.id);
    const active = own.filter((v) => v.is_active);
    const priced = (active.length > 0 ? active : own).map((v) => Number(v.selling_price_cents));
    const defaultVariant = own.find((v) => v.is_default) ?? own[0] ?? null;
    return {
      id: product.id,
      name: product.name,
      imageUrl: product.image_path ? (images.get(product.image_path) ?? null) : null,
      category: product.category_id
        ? { id: product.category_id, name: categoryNames.get(product.category_id) ?? '' }
        : null,
      taxCategory: {
        id: product.tax_category_id,
        name: taxNames.get(product.tax_category_id) ?? '',
      },
      unit: product.unit,
      trackStock: product.track_stock,
      isActive: product.is_active,
      variantCount: own.length,
      defaultVariant: defaultVariant
        ? {
            id: defaultVariant.id,
            sku: defaultVariant.sku,
            sellingPriceCents: Number(defaultVariant.selling_price_cents),
            costPriceCents: costs ? (costs.get(defaultVariant.id) ?? 0) : null,
          }
        : null,
      priceFromCents: priced.length > 0 ? Math.min(...priced) : null,
      priceToCents: priced.length > 0 ? Math.max(...priced) : null,
    };
  });

  return { items, total, page: query.page, pageSize: query.pageSize };
}

export async function getProduct(
  db: Db,
  business: BusinessContext,
  productId: string,
): Promise<ProductDetailDto> {
  const product = await loadProduct(db.userDb, business.businessId, productId);
  return buildDetail(db, business, product);
}

/** Resolves a scanned barcode or typed SKU to one variant (used by checkout in Phase 4). */
export async function lookupByCode(
  db: Db,
  business: BusinessContext,
  code: string,
): Promise<VariantLookupDto> {
  const variantId = await findVariantIdByCode(db.userDb, business.businessId, code);
  if (!variantId) {
    throw new NotFoundError('No item matches that code');
  }
  const productId = await loadVariantProductId(db.userDb, business.businessId, variantId);
  const detail = await getProduct(db, business, productId);
  const variant = detail.variants.find((v) => v.id === variantId);
  if (!variant) {
    throw new NotFoundError('No item matches that code');
  }
  return {
    variant,
    product: {
      id: detail.id,
      name: detail.name,
      isActive: detail.isActive,
      unit: detail.unit,
      trackStock: detail.trackStock,
      taxCategory: detail.taxCategory,
    },
  };
}

// ---- Writes -------------------------------------------------------------------

export function createProduct(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateProductBody,
) {
  return rpcCreateProduct(db.service, actorUserId, business.businessId, body);
}

export function updateProduct(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  productId: string,
  body: UpdateProductBody,
): Promise<void> {
  // Only the fields that were sent; `null` is meaningful (clear the category).
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.description !== undefined) patch.description = body.description;
  if (body.categoryId !== undefined) patch.category_id = body.categoryId;
  if (body.taxCategoryId !== undefined) patch.tax_category_id = body.taxCategoryId;
  if (body.unit !== undefined) patch.unit = body.unit;
  if (body.trackStock !== undefined) patch.track_stock = body.trackStock;
  if (body.isActive !== undefined) patch.is_active = body.isActive;
  return rpcUpdateProduct(db.service, actorUserId, business.businessId, productId, patch);
}

export function addVariant(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  productId: string,
  body: AddVariantBody,
): Promise<string> {
  return rpcAddVariant(db.service, actorUserId, business.businessId, productId, body);
}

export function updateVariant(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  variantId: string,
  body: UpdateVariantBody,
): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.sku !== undefined) patch.sku = body.sku;
  if (body.sellingPriceCents !== undefined) patch.selling_price_cents = body.sellingPriceCents;
  if (body.costPriceCents !== undefined) patch.cost_price_cents = body.costPriceCents;
  if (body.isActive !== undefined) patch.is_active = body.isActive;
  return rpcUpdateVariant(db.service, actorUserId, business.businessId, variantId, patch);
}

export async function addBarcode(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  variantId: string,
  code: string,
): Promise<{ id: string; code: string }> {
  await assertVariantInBusiness(db.service, business.businessId, variantId);
  if (
    (await countBarcodes(db.service, business.businessId, variantId)) >= MAX_BARCODES_PER_VARIANT
  ) {
    throw new ConflictError(`A variant can have at most ${MAX_BARCODES_PER_VARIANT} barcodes`);
  }
  const barcode = await insertBarcode(db.service, business.businessId, variantId, code);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'barcode.added',
    entityType: 'variant',
    entityId: variantId,
    metadata: { code },
  });
  return { id: barcode.id, code: barcode.code };
}

export async function removeBarcode(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  barcodeId: string,
): Promise<void> {
  const removed = await deleteBarcode(db.service, business.businessId, barcodeId);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'barcode.removed',
    entityType: 'variant',
    entityId: removed.variant_id,
    metadata: { code: removed.code },
  });
}
