import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import {
  branchIsVisible,
  loadActorNames,
  loadMovements,
  loadReversedIds,
  loadSummary,
  rpcRecordMovement,
  rpcReverseMovement,
  rpcSetReorderLevel,
  searchStock,
} from './stock.repository.js';
import type {
  AdjustmentBody,
  MovementListDto,
  MovementsQuery,
  ReorderLevelBody,
  StockListDto,
  StockListQuery,
  StockSummaryDto,
} from './stock.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const num = (value: number | string): number => Number(value);
const numOrNull = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

/**
 * A branch the caller cannot use looks the same as one that does not exist,
 * so branch ids cannot be probed.
 */
async function assertBranch(db: Db, business: BusinessContext, branchId: string): Promise<void> {
  if (!(await branchIsVisible(db.userDb, business.businessId, branchId))) {
    throw new NotFoundError('Branch not found');
  }
}

export async function listStock(
  db: Db,
  business: BusinessContext,
  query: StockListQuery,
): Promise<StockListDto> {
  await assertBranch(db, business, query.branchId);
  const rows = await searchStock(db.userDb, business.businessId, query);

  let total = num(rows[0]?.total_count ?? 0);
  if (rows.length === 0 && query.page > 1) {
    // An empty page past the end still needs the real total.
    const first = await searchStock(db.userDb, business.businessId, {
      ...query,
      page: 1,
      pageSize: 1,
    });
    total = num(first[0]?.total_count ?? 0);
  }

  return {
    items: rows.map((row) => ({
      variantId: row.variant_id,
      productId: row.product_id,
      productName: row.product_name,
      variantName: row.variant_name,
      sku: row.sku,
      unit: row.unit,
      quantity: num(row.quantity),
      reorderLevel: numOrNull(row.reorder_level),
      isLow: row.is_low,
      costPriceCents: numOrNull(row.cost_price_cents),
      valueCents: numOrNull(row.value_cents),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getSummary(
  db: Db,
  business: BusinessContext,
  branchId: string,
): Promise<StockSummaryDto> {
  await assertBranch(db, business, branchId);
  const row = await loadSummary(db.userDb, business.businessId, branchId);
  return {
    itemCount: num(row?.item_count ?? 0),
    lowCount: num(row?.low_count ?? 0),
    outCount: num(row?.out_count ?? 0),
    valueCents: numOrNull(row?.value_cents ?? null),
    uncostedCount: num(row?.uncosted_count ?? 0),
  };
}

export async function listMovements(
  db: Db,
  business: BusinessContext,
  query: MovementsQuery,
): Promise<MovementListDto> {
  await assertBranch(db, business, query.branchId);
  const { rows, total } = await loadMovements(
    db.userDb,
    business.businessId,
    query.branchId,
    query.variantId,
    query.page,
    query.pageSize,
  );
  const [reversed, names] = await Promise.all([
    loadReversedIds(
      db.userDb,
      business.businessId,
      rows.map((r) => r.id),
    ),
    loadActorNames(db.userDb, [...new Set(rows.map((r) => r.actor_user_id))]),
  ]);

  return {
    items: rows.map((row) => ({
      id: row.id,
      variantId: row.variant_id,
      productName: row.product_variants?.products.name ?? '',
      variantName: row.product_variants?.name ?? '',
      sku: row.product_variants?.sku ?? '',
      quantityDelta: num(row.quantity_delta),
      quantityAfter: num(row.quantity_after),
      reason: row.reason,
      note: row.note,
      reversesMovementId: row.reverses_movement_id,
      reversed: reversed.has(row.id),
      actorName: names.get(row.actor_user_id) ?? null,
      createdAt: row.created_at,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

// Writes: the database functions re-check permission, branch access and the
// business of every id, and write the audit entry in the same transaction.

export function recordAdjustment(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: AdjustmentBody,
) {
  return rpcRecordMovement(db.service, actorUserId, business.businessId, body);
}

export function reverseMovement(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  movementId: string,
  note: string | undefined,
) {
  return rpcReverseMovement(db.service, actorUserId, business.businessId, movementId, note);
}

export function setReorderLevel(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: ReorderLevelBody,
) {
  return rpcSetReorderLevel(
    db.service,
    actorUserId,
    business.businessId,
    body.branchId,
    body.variantId,
    body.reorderLevel,
  );
}
