import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  loadBranchNames,
  loadCategoryNames,
  loadPersonNames,
  loadProgress,
  loadStocktake,
  loadStocktakes,
  rpcCancel,
  rpcComplete,
  rpcRecordCount,
  rpcStart,
  searchLines,
  type StocktakeRow,
} from './stocktakes.repository.js';
import type {
  ListStocktakesQuery,
  RecordCountBody,
  StartStocktakeBody,
  StocktakeDetailDto,
  StocktakeDto,
  StocktakeLinesDto,
  StocktakeLinesQuery,
  StocktakeListDto,
} from './stocktakes.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const numOrNull = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

async function describe(
  db: Db,
  business: BusinessContext,
  rows: StocktakeRow[],
): Promise<StocktakeDto[]> {
  const [branches, categories, people] = await Promise.all([
    loadBranchNames(db.service, business.businessId, [...new Set(rows.map((r) => r.branch_id))]),
    loadCategoryNames(db.userDb, business.businessId, [
      ...new Set(rows.map((r) => r.category_id).filter((id): id is string => id !== null)),
    ]),
    loadPersonNames(db.userDb, [...new Set(rows.map((r) => r.started_by))]),
  ]);
  return rows.map((row) => ({
    id: row.id,
    branch: { id: row.branch_id, name: branches.get(row.branch_id) ?? '' },
    name: row.name,
    category: row.category_id
      ? { id: row.category_id, name: categories.get(row.category_id) ?? '' }
      : null,
    status: row.status,
    startedAt: row.started_at,
    startedByName: people.get(row.started_by) ?? null,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
  }));
}

export async function listStocktakes(
  db: Db,
  business: BusinessContext,
  query: ListStocktakesQuery,
): Promise<StocktakeListDto> {
  if (!(await branchIsVisible(db.userDb, business.businessId, query.branchId))) {
    throw new NotFoundError('Branch not found');
  }
  const { rows, total } = await loadStocktakes(db.userDb, business.businessId, query);
  return {
    items: await describe(db, business, rows),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getStocktake(
  db: Db,
  business: BusinessContext,
  stocktakeId: string,
): Promise<StocktakeDetailDto> {
  const row = await loadStocktake(db.userDb, business.businessId, stocktakeId);
  if (!row) throw new NotFoundError('Stocktake not found');
  const [[dto], progress] = await Promise.all([
    describe(db, business, [row]),
    loadProgress(db.userDb, business.businessId, stocktakeId),
  ]);
  return { ...(dto as StocktakeDto), progress };
}

export async function listLines(
  db: Db,
  business: BusinessContext,
  stocktakeId: string,
  query: StocktakeLinesQuery,
): Promise<StocktakeLinesDto> {
  const row = await loadStocktake(db.userDb, business.businessId, stocktakeId);
  if (!row) throw new NotFoundError('Stocktake not found');

  const lines = await searchLines(db.userDb, business.businessId, stocktakeId, query);
  let total = Number(lines[0]?.total_count ?? 0);
  if (lines.length === 0 && query.page > 1) {
    // An empty page past the end still needs the real total.
    const first = await searchLines(db.userDb, business.businessId, stocktakeId, query, 1, 1);
    total = Number(first[0]?.total_count ?? 0);
  }
  return {
    items: lines.map((line) => ({
      variantId: line.variant_id,
      productName: line.product_name,
      variantName: line.variant_name,
      sku: line.sku,
      unit: line.unit,
      expected: numOrNull(line.expected_quantity),
      counted: numOrNull(line.counted_quantity),
      variance: numOrNull(line.variance),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

// Writes: the database functions re-check permission, branch access and the
// business of every id, and write the audit entry.

export function startStocktake(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: StartStocktakeBody,
) {
  return rpcStart(db.service, actorUserId, business.businessId, body);
}

export function recordCount(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  stocktakeId: string,
  body: RecordCountBody,
) {
  return rpcRecordCount(db.service, actorUserId, business.businessId, stocktakeId, body);
}

export function completeStocktake(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  stocktakeId: string,
) {
  return rpcComplete(db.service, actorUserId, business.businessId, stocktakeId);
}

export function cancelStocktake(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  stocktakeId: string,
) {
  return rpcCancel(db.service, actorUserId, business.businessId, stocktakeId);
}
