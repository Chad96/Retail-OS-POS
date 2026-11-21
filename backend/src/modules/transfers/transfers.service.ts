import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  loadBranchNames,
  loadPersonNames,
  loadTransfer,
  loadTransferItems,
  loadTransfers,
  rpcCancelTransfer,
  rpcCreateTransfer,
  rpcReceiveTransfer,
  type TransferRow,
} from './transfers.repository.js';
import type {
  CreateTransferBody,
  ListTransfersQuery,
  ReceiveBody,
  TransferDetailDto,
  TransferListDto,
  TransferSummaryDto,
} from './transfers.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const num = (value: number | string): number => Number(value);

function summarise(row: TransferRow, names: Map<string, string>): TransferSummaryDto {
  return {
    id: row.id,
    from: { id: row.from_branch_id, name: names.get(row.from_branch_id) ?? '' },
    to: { id: row.to_branch_id, name: names.get(row.to_branch_id) ?? '' },
    status: row.status,
    note: row.note,
    itemCount: row.stock_transfer_items[0]?.count ?? 0,
    createdAt: row.created_at,
    receivedAt: row.received_at,
    cancelledAt: row.cancelled_at,
  };
}

export async function listTransfers(
  db: Db,
  business: BusinessContext,
  query: ListTransfersQuery,
): Promise<TransferListDto> {
  // A branch the caller cannot use looks like one that does not exist.
  if (!(await branchIsVisible(db.userDb, business.businessId, query.branchId))) {
    throw new NotFoundError('Branch not found');
  }
  const { rows, total } = await loadTransfers(db.userDb, business.businessId, query);
  const names = await loadBranchNames(db.service, business.businessId, [
    ...new Set(rows.flatMap((r) => [r.from_branch_id, r.to_branch_id])),
  ]);
  return {
    items: rows.map((row) => summarise(row, names)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getTransfer(
  db: Db,
  business: BusinessContext,
  transferId: string,
): Promise<TransferDetailDto> {
  const row = await loadTransfer(db.userDb, business.businessId, transferId);
  if (!row) throw new NotFoundError('Transfer not found');

  const [items, branchNames, personNames] = await Promise.all([
    loadTransferItems(db.userDb, business.businessId, transferId),
    loadBranchNames(db.service, business.businessId, [row.from_branch_id, row.to_branch_id]),
    loadPersonNames(
      db.userDb,
      [row.created_by, row.received_by].filter((id): id is string => id !== null),
    ),
  ]);

  return {
    ...summarise(row, branchNames),
    itemCount: items.length,
    createdByName: personNames.get(row.created_by) ?? null,
    receivedByName: row.received_by ? (personNames.get(row.received_by) ?? null) : null,
    items: items
      .map((item) => ({
        variantId: item.variant_id,
        productName: item.product_variants?.products.name ?? '',
        variantName: item.product_variants?.name ?? '',
        sku: item.product_variants?.sku ?? '',
        unit: item.product_variants?.products.unit ?? 'each',
        quantitySent: num(item.quantity_sent),
        quantityReceived: item.quantity_received === null ? null : num(item.quantity_received),
      }))
      .sort((a, b) => a.productName.localeCompare(b.productName) || a.sku.localeCompare(b.sku)),
  };
}

// Writes: the database functions re-check permission, branch access and the
// business of every id, lock the transfer, and write the audit entry together
// with the stock movements.

export function createTransfer(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateTransferBody,
) {
  return rpcCreateTransfer(db.service, actorUserId, business.businessId, body);
}

export function receiveTransfer(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  transferId: string,
  body: ReceiveBody,
) {
  return rpcReceiveTransfer(db.service, actorUserId, business.businessId, transferId, body);
}

export function cancelTransfer(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  transferId: string,
) {
  return rpcCancelTransfer(db.service, actorUserId, business.businessId, transferId);
}
