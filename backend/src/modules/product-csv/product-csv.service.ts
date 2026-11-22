import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { toCsv } from '../../core/csv/csv.js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import { ForbiddenError, ValidationError } from '../../core/errors/app-error.js';
import { centsToDecimal } from '../../core/money/parse.js';
import {
  loadBarcodes,
  loadCategoryNames,
  loadCosts,
  loadVariants,
} from '../products/products.repository.js';
import { parseProductCsv, type ImportRow } from './product-csv.parse.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

export interface ImportResult {
  created: number;
  updated: number;
  skipped: number;
  categoriesCreated: number;
}

const PAGE = 500;

/** The columns of an exported file; an import accepts the same headings. */
const BASE_HEADER = [
  'Name',
  'SKU',
  'Variant',
  'Category',
  'VAT category',
  'Unit',
  'Track stock',
  'Price (incl. VAT)',
];

interface ProductPageRow {
  id: string;
  name: string;
  category_id: string | null;
  tax_category_id: string;
  unit: string;
  track_stock: boolean;
}

export interface ExportOptions {
  status: 'active' | 'archived' | 'all';
  categoryId?: string | undefined;
}

/**
 * Every variant as one row. Read through the caller's own client, so Row Level
 * Security decides what is included: a cashier's file simply has no cost
 * column, and cost is never even requested for them.
 */
export async function exportProducts(
  db: Db,
  business: BusinessContext,
  options: ExportOptions,
): Promise<string> {
  const businessId = business.businessId;
  const withCosts = business.permissions.has('products.view_costs');

  const [categories, taxes] = await Promise.all([
    loadCategoryNames(db.userDb, businessId),
    db.userDb.from('tax_categories').select('id, name').eq('business_id', businessId),
  ]);
  throwIfError(taxes.error);
  const taxNames = new Map(
    ((taxes.data ?? []) as Array<{ id: string; name: string }>).map((t) => [t.id, t.name]),
  );

  const header = [...BASE_HEADER, ...(withCosts ? ['Cost price'] : []), 'Barcodes'];
  const rows: string[][] = [header];

  for (let from = 0; ; from += PAGE) {
    let query = db.userDb
      .from('products')
      .select('id, name, category_id, tax_category_id, unit, track_stock')
      .eq('business_id', businessId)
      .order('name')
      .order('id')
      .range(from, from + PAGE - 1);
    if (options.status === 'active') query = query.eq('is_active', true);
    if (options.status === 'archived') query = query.eq('is_active', false);
    if (options.categoryId) query = query.eq('category_id', options.categoryId);
    const { data, error } = await query;
    if (pastTheEnd(error) !== null) break; // an exact multiple of the page size
    throwIfError(error);
    const products = (data ?? []) as ProductPageRow[];
    if (products.length === 0) break;

    const variants = await loadVariants(
      db.userDb,
      businessId,
      products.map((p) => p.id),
    );
    const variantIds = variants.map((v) => v.id);
    const [barcodes, costs] = await Promise.all([
      loadBarcodes(db.userDb, businessId, variantIds),
      withCosts ? loadCosts(db.userDb, businessId, variantIds) : Promise.resolve(new Map()),
    ]);
    const codesBy = new Map<string, string[]>();
    for (const b of barcodes)
      codesBy.set(b.variant_id, [...(codesBy.get(b.variant_id) ?? []), b.code]);

    for (const product of products) {
      for (const variant of variants
        .filter((v) => v.product_id === product.id)
        .sort((a, b) => a.sku.localeCompare(b.sku))) {
        rows.push([
          product.name,
          variant.sku,
          variant.name,
          product.category_id ? (categories.get(product.category_id) ?? '') : '',
          taxNames.get(product.tax_category_id) ?? '',
          product.unit,
          product.track_stock ? 'yes' : 'no',
          centsToDecimal(Number(variant.selling_price_cents)),
          ...(withCosts
            ? [costs.has(variant.id) ? centsToDecimal(costs.get(variant.id) as number) : '']
            : []),
          (codesBy.get(variant.id) ?? []).sort().join(';'),
        ]);
      }
    }
    if (products.length < PAGE) break;
  }
  return toCsv(rows);
}

export interface ImportOptions {
  dryRun: boolean;
  updateExisting: boolean;
}

/**
 * Checks the whole file, then lets the database apply it in one transaction.
 * A preview runs the same work and rolls it back, so what it reports is what an
 * import would do. Nothing is written unless every row is good.
 */
export async function importProducts(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  text: string,
  options: ImportOptions,
): Promise<ImportResult & { dryRun: boolean }> {
  if (!business.permissions.has('products.manage')) {
    throw new ForbiddenError('You do not have permission to import products');
  }
  const outcome = parseProductCsv(text);
  if (!outcome.ok) {
    throw new ValidationError(outcome.message, { rows: outcome.issues });
  }
  if (outcome.hasCostColumn && !business.permissions.has('products.view_costs')) {
    throw new ForbiddenError('You are not allowed to import cost prices. Remove the cost column.');
  }

  const { data, error } = await db.service.rpc('import_products', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_rows: outcome.rows satisfies ImportRow[],
    p_update_existing: options.updateExisting,
    p_dry_run: options.dryRun,
  });

  // A preview ends by raising RO005 with the result as its message, so that
  // everything it did is rolled back.
  if (error && error.code === 'RO005') {
    return { ...(JSON.parse(error.message) as ImportResult), dryRun: true };
  }
  throwIfError(error);
  return { ...(data as ImportResult), dryRun: false };
}
