import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import { loadSupplierNames } from '../purchase-orders/purchase-orders.repository.js';
import { loadStaffNames } from '../registers/registers.repository.js';
import { loadBranchNames } from '../sales/sales.repository.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  loadCostHistory,
  loadOrderNumbers,
  loadPurchaseHistory,
  loadReceipt,
  loadReceiptLines,
  loadReceiptNumbers,
  loadReceipts,
  loadReceiptsForOrder,
  rpcConfirmReceipt,
  rpcDiscardReceipt,
  rpcSaveReceipt,
  variantExists,
  type ReceiptRow,
} from './goods-receipts.repository.js';
import type {
  ConfirmReceiptResultDto,
  CostHistoryDto,
  CreateReceiptBody,
  HistoryQuery,
  ListReceiptsQuery,
  PurchaseHistoryDto,
  ReceiptDetailDto,
  ReceiptListDto,
  ReceiptSummaryDto,
  UpdateReceiptBody,
} from './goods-receipts.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const num = (value: number | string): number => Number(value);

interface Names {
  suppliers: Map<string, string>;
  branches: Map<string, string>;
  people: Map<string, string>;
  orders: Map<string, string | null>;
}

async function namesFor(db: Db, business: BusinessContext, rows: ReceiptRow[]): Promise<Names> {
  const peopleIds = new Set<string>();
  for (const r of rows) {
    for (const id of [r.created_by, r.confirmed_by, r.discarded_by]) if (id) peopleIds.add(id);
  }
  const [suppliers, branches, people, orders] = await Promise.all([
    loadSupplierNames(db.userDb, business.businessId, [...new Set(rows.map((r) => r.supplier_id))]),
    loadBranchNames(db.service, business.businessId, [...new Set(rows.map((r) => r.branch_id))]),
    loadStaffNames(db.service, [...peopleIds]),
    loadOrderNumbers(db.userDb, business.businessId, [
      ...new Set(rows.map((r) => r.purchase_order_id)),
    ]),
  ]);
  return { suppliers, branches, people, orders };
}

function summarise(row: ReceiptRow, names: Names): ReceiptSummaryDto {
  return {
    id: row.id,
    grnNumber: row.grn_number,
    status: row.status,
    purchaseOrder: {
      id: row.purchase_order_id,
      poNumber: names.orders.get(row.purchase_order_id) ?? null,
    },
    supplier: { id: row.supplier_id, name: names.suppliers.get(row.supplier_id) ?? '' },
    branch: { id: row.branch_id, name: names.branches.get(row.branch_id) ?? '' },
    supplierInvoiceRef: row.supplier_invoice_ref,
    receivedOn: row.received_on,
    totalCostCents: num(row.total_cost_cents),
    lineCount: row.goods_receipt_lines?.[0]?.count ?? 0,
    createdByName: names.people.get(row.created_by) ?? null,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
  };
}

export async function listReceipts(
  db: Db,
  business: BusinessContext,
  query: ListReceiptsQuery,
): Promise<ReceiptListDto> {
  // A branch the caller cannot use looks the same as one that does not exist.
  if (!(await branchIsVisible(db.userDb, business.businessId, query.branchId))) {
    throw new NotFoundError('Branch not found');
  }
  const { rows, total } = await loadReceipts(db.userDb, business.businessId, query);
  const names = await namesFor(db, business, rows);
  return {
    items: rows.map((row) => summarise(row, names)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** The notes written against one purchase order. */
export async function listReceiptsForOrder(
  db: Db,
  business: BusinessContext,
  purchaseOrderId: string,
): Promise<ReceiptSummaryDto[]> {
  const rows = await loadReceiptsForOrder(db.userDb, business.businessId, purchaseOrderId);
  const names = await namesFor(db, business, rows);
  return rows.map((row) => summarise(row, names));
}

export async function getReceipt(
  db: Db,
  business: BusinessContext,
  receiptId: string,
): Promise<ReceiptDetailDto> {
  const row = await loadReceipt(db.userDb, business.businessId, receiptId);
  if (!row) throw new NotFoundError('Goods-received note not found');
  const [lines, names] = await Promise.all([
    loadReceiptLines(db.userDb, business.businessId, receiptId),
    namesFor(db, business, [row]),
  ]);
  const person = (id: string | null) => (id ? (names.people.get(id) ?? null) : null);
  return {
    ...summarise(row, names),
    version: row.version,
    supplierInvoiceTotalCents:
      row.supplier_invoice_total_cents === null ? null : num(row.supplier_invoice_total_cents),
    note: row.note,
    lines: lines.map((line) => ({
      lineNo: line.line_no,
      orderLineNo: line.purchase_order_lines?.line_no ?? 0,
      variantId: line.variant_id,
      description: line.description,
      sku: line.sku,
      unit: line.unit,
      quantity: num(line.quantity),
      orderedQuantity: num(line.purchase_order_lines?.quantity ?? 0),
      unitCostCents: num(line.unit_cost_cents),
      lineTotalCents: num(line.line_total_cents),
      updateCost: line.update_cost,
    })),
    confirmedByName: person(row.confirmed_by),
    discardedByName: person(row.discarded_by),
    discardedAt: row.discarded_at,
  };
}

/** Saves a draft count. Nothing moves in stock until it is confirmed. */
export async function createReceipt(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
  body: CreateReceiptBody,
): Promise<ReceiptDetailDto> {
  const saved = await rpcSaveReceipt(
    db.service,
    actorUserId,
    business.businessId,
    null,
    purchaseOrderId,
    body,
  );
  return getReceipt(db, business, saved.goodsReceiptId);
}

export async function updateReceipt(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  receiptId: string,
  body: UpdateReceiptBody,
): Promise<ReceiptDetailDto> {
  await rpcSaveReceipt(db.service, actorUserId, business.businessId, receiptId, null, body);
  return getReceipt(db, business, receiptId);
}

/** The moment stock moves: the database does it all in one transaction. */
export function confirmReceipt(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  receiptId: string,
  version: number,
): Promise<ConfirmReceiptResultDto> {
  return rpcConfirmReceipt(db.service, actorUserId, business.businessId, receiptId, version);
}

export async function discardReceipt(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  receiptId: string,
): Promise<ReceiptDetailDto> {
  await rpcDiscardReceipt(db.service, actorUserId, business.businessId, receiptId);
  return getReceipt(db, business, receiptId);
}

export async function getCostHistory(
  db: Db,
  business: BusinessContext,
  variantId: string,
  query: HistoryQuery,
): Promise<CostHistoryDto> {
  if (!(await variantExists(db.userDb, business.businessId, variantId))) {
    throw new NotFoundError('Item not found');
  }
  const { rows, total } = await loadCostHistory(db.userDb, business.businessId, variantId, query);
  const [people, numbers] = await Promise.all([
    loadStaffNames(db.service, [
      ...new Set(rows.map((r) => r.changed_by).filter((id) => id !== null)),
    ]),
    loadReceiptNumbers(db.userDb, business.businessId, [
      ...new Set(rows.map((r) => r.goods_receipt_id).filter((id) => id !== null)),
    ]),
  ]);
  return {
    items: rows.map((row) => ({
      id: row.id,
      oldCostCents: row.old_cost_cents === null ? null : num(row.old_cost_cents),
      newCostCents: num(row.new_cost_cents),
      source: row.source,
      goodsReceipt: row.goods_receipt_id
        ? { id: row.goods_receipt_id, grnNumber: numbers.get(row.goods_receipt_id) ?? null }
        : null,
      changedByName: row.changed_by ? (people.get(row.changed_by) ?? null) : null,
      createdAt: row.created_at,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getPurchaseHistory(
  db: Db,
  business: BusinessContext,
  variantId: string,
  query: HistoryQuery,
): Promise<PurchaseHistoryDto> {
  if (!(await variantExists(db.userDb, business.businessId, variantId))) {
    throw new NotFoundError('Item not found');
  }
  const { rows, total } = await loadPurchaseHistory(
    db.userDb,
    business.businessId,
    variantId,
    query,
  );
  const receipts = rows.flatMap((r) => (r.goods_receipts ? [r.goods_receipts] : []));
  const [suppliers, orders] = await Promise.all([
    loadSupplierNames(db.userDb, business.businessId, [
      ...new Set(receipts.map((g) => g.supplier_id)),
    ]),
    loadOrderNumbers(db.userDb, business.businessId, [
      ...new Set(receipts.map((g) => g.purchase_order_id)),
    ]),
  ]);
  return {
    items: rows.flatMap((row) => {
      const g = row.goods_receipts;
      if (!g) return [];
      return [
        {
          goodsReceiptId: g.id,
          grnNumber: g.grn_number,
          receivedOn: g.received_on,
          supplier: { id: g.supplier_id, name: suppliers.get(g.supplier_id) ?? '' },
          poNumber: orders.get(g.purchase_order_id) ?? null,
          quantity: num(row.quantity),
          unitCostCents: num(row.unit_cost_cents),
        },
      ];
    }),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
