import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { recordAudit } from '../../core/audit/audit.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../core/errors/app-error.js';
import { loadVariantProductId } from '../products/products.repository.js';
import { getProduct } from '../products/products.service.js';
import { loadPersonNames } from '../sales/sales.repository.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  countParked,
  insertParked,
  loadParked,
  loadParkedList,
  takeParked,
  type ParkedRow,
} from './parked-sales.repository.js';
import {
  MAX_PARKED_PER_BRANCH,
  type ParkedSaleDto,
  type ParkedSaleListDto,
  type ParkSaleBody,
  type ResumedLineDto,
  type ResumedSaleDto,
  type StoredCart,
} from './parked-sales.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

type ResolvedVariant = NonNullable<ResumedLineDto['product']> | null;

/**
 * The item as it is sold TODAY (current price, VAT rate, picture), or null when
 * it no longer exists or has been switched off. Read through the caller's own
 * client, so Row Level Security applies.
 */
async function resolveVariant(
  db: Db,
  business: BusinessContext,
  variantId: string,
): Promise<ResolvedVariant> {
  let productId: string;
  try {
    productId = await loadVariantProductId(db.userDb, business.businessId, variantId);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
  const product = await getProduct(db, business, productId);
  const variant = product.variants.find((v) => v.id === variantId);
  if (!variant || !variant.isActive || !product.isActive) return null;
  return {
    productId: product.id,
    name: variant.name ? `${product.name} - ${variant.name}` : product.name,
    variantName: variant.name,
    sku: variant.sku,
    unit: product.unit,
    unitPriceCents: variant.sellingPriceCents,
    rateBps: variant.vat.rateBps ?? 0,
    tracksStock: product.trackStock,
    imageUrl: product.imageUrl,
  };
}

/** "2 x Milk, 1 x Bread and 3 more", short enough for a list row. */
export function describeBasket(lines: Array<{ name: string; quantity: number }>): string {
  const shown = lines.slice(0, 3).map((line) => `${line.quantity} x ${line.name}`);
  const more = lines.length - shown.length;
  const text = more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
  return text.length <= 200 ? text : `${text.slice(0, 197)}...`;
}

function toDto(row: ParkedRow, people: Map<string, string>): ParkedSaleDto {
  return {
    id: row.id,
    branchId: row.branch_id,
    label: row.label,
    summary: row.summary,
    itemCount: row.item_count,
    parkedByName: people.get(row.parked_by) ?? null,
    createdAt: row.created_at,
  };
}

export async function listParked(
  db: Db,
  business: BusinessContext,
  branchId: string,
): Promise<ParkedSaleListDto> {
  // A branch the caller cannot use looks the same as one that does not exist.
  if (!(await branchIsVisible(db.userDb, business.businessId, branchId))) {
    throw new NotFoundError('Branch not found');
  }
  const rows = await loadParkedList(db.userDb, business.businessId, branchId);
  const people = await loadPersonNames(db.userDb, [...new Set(rows.map((r) => r.parked_by))]);
  return { items: rows.map((row) => toDto(row, people)) };
}

/** Sets a basket aside. Nothing is charged and no stock moves. */
export async function parkSale(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: ParkSaleBody,
): Promise<ParkedSaleDto> {
  if (!(await branchIsVisible(db.userDb, business.businessId, body.branchId))) {
    throw new NotFoundError('Branch not found');
  }
  const hasDiscount = Boolean(body.discount) || body.items.some((item) => item.discount);
  if (hasDiscount && !business.permissions.has('sales.discount')) {
    throw new ForbiddenError('You do not have permission to give discounts');
  }
  if (
    (await countParked(db.service, business.businessId, body.branchId)) >= MAX_PARKED_PER_BRANCH
  ) {
    throw new ConflictError(
      `This branch already has ${MAX_PARKED_PER_BRANCH} parked sales. Finish or discard some first.`,
    );
  }

  // Every item must exist today; the names make the list readable.
  const resolved = await Promise.all(
    body.items.map((item) => resolveVariant(db, business, item.variantId)),
  );
  const named = body.items.map((item, i) => {
    const product = resolved[i];
    if (!product) {
      throw new ValidationError(
        'An item on this sale can no longer be sold. Remove it and try again.',
      );
    }
    return { name: product.name, quantity: item.quantity };
  });

  const cart: StoredCart = {
    items: body.items,
    ...(body.discount ? { discount: body.discount } : {}),
  };
  const row = await insertParked(db.service, {
    businessId: business.businessId,
    branchId: body.branchId,
    parkedBy: actorUserId,
    label: body.label ?? null,
    cart,
    itemCount: body.items.length,
    summary: describeBasket(named),
  });
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'sale.parked',
    entityType: 'parked_sale',
    entityId: row.id,
    metadata: { branchId: body.branchId, itemCount: body.items.length },
  });
  const people = await loadPersonNames(db.userDb, [actorUserId]);
  return toDto(row, people);
}

/**
 * Takes a parked sale back to the till. It leaves the list in the same step, so
 * two tills cannot both pick it up. Prices, VAT and availability are the
 * CURRENT ones; an item that can no longer be sold comes back with no product.
 */
export async function resumeParked(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  parkedId: string,
): Promise<ResumedSaleDto> {
  // Seen through the caller's own client first: a basket from a branch they
  // cannot use looks the same as one that does not exist.
  const visible = await loadParked(db.userDb, business.businessId, parkedId);
  if (!visible) throw new NotFoundError('Parked sale not found');

  // Today's prices are read BEFORE the basket leaves the list, so a failure here
  // cannot lose it. Only then is it taken, in one statement: if another till got
  // there first this fails with "already picked up" and nothing is handed out twice.
  const cart = visible.cart;
  const lines: ResumedLineDto[] = await Promise.all(
    cart.items.map(async (item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
      ...(item.discount ? { discount: item.discount } : {}),
      product: await resolveVariant(db, business, item.variantId),
    })),
  );
  const row = await takeParked(db.service, business.businessId, parkedId);
  if (!row) throw new NotFoundError('That parked sale was already picked up');
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'sale.resumed',
    entityType: 'parked_sale',
    entityId: row.id,
    metadata: { branchId: row.branch_id, itemCount: row.item_count },
  });
  return {
    id: row.id,
    label: row.label,
    ...(cart.discount ? { discount: cart.discount } : {}),
    lines,
  };
}

/** Throws a parked sale away. */
export async function discardParked(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  parkedId: string,
): Promise<void> {
  const visible = await loadParked(db.userDb, business.businessId, parkedId);
  if (!visible) throw new NotFoundError('Parked sale not found');
  const row = await takeParked(db.service, business.businessId, parkedId);
  if (!row) throw new NotFoundError('That parked sale was already picked up');
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'sale.park_discarded',
    entityType: 'parked_sale',
    entityId: row.id,
    metadata: { branchId: row.branch_id, itemCount: row.item_count },
  });
}
