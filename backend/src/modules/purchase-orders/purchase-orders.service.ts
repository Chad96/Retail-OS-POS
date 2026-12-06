import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { recordAudit } from '../../core/audit/audit.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import { loadStaffNames } from '../registers/registers.repository.js';
import { loadBranchNames } from '../sales/sales.repository.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  loadApprovalThreshold,
  loadPurchaseOrder,
  loadPurchaseOrderLines,
  loadPurchaseOrders,
  loadReceivedQuantities,
  loadSupplierNames,
  rpcApprovePurchaseOrder,
  rpcCancelPurchaseOrder,
  rpcClosePurchaseOrder,
  rpcDeclinePurchaseOrder,
  rpcSavePurchaseOrder,
  rpcSubmitPurchaseOrder,
  upsertApprovalThreshold,
  type PurchaseOrderRow,
} from './purchase-orders.repository.js';
import type {
  CreatePurchaseOrderBody,
  ListPurchaseOrdersQuery,
  PurchaseOrderDetailDto,
  PurchaseOrderListDto,
  PurchaseOrderSummaryDto,
  PurchasingSettingsDto,
  UpdatePurchaseOrderBody,
} from './purchase-orders.schema.js';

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
}

async function namesFor(
  db: Db,
  business: BusinessContext,
  rows: PurchaseOrderRow[],
): Promise<Names> {
  const peopleIds = new Set<string>();
  for (const r of rows) {
    for (const id of [
      r.created_by,
      r.submitted_by,
      r.approved_by,
      r.declined_by,
      r.cancelled_by,
      r.closed_by,
    ]) {
      if (id) peopleIds.add(id);
    }
  }
  const [suppliers, branches, people] = await Promise.all([
    loadSupplierNames(db.userDb, business.businessId, [...new Set(rows.map((r) => r.supplier_id))]),
    loadBranchNames(db.service, business.businessId, [...new Set(rows.map((r) => r.branch_id))]),
    loadStaffNames(db.service, [...peopleIds]),
  ]);
  return { suppliers, branches, people };
}

function summarise(row: PurchaseOrderRow, names: Names): PurchaseOrderSummaryDto {
  return {
    id: row.id,
    poNumber: row.po_number,
    status: row.status,
    supplier: { id: row.supplier_id, name: names.suppliers.get(row.supplier_id) ?? '' },
    branch: { id: row.branch_id, name: names.branches.get(row.branch_id) ?? '' },
    expectedDate: row.expected_date,
    totalCents: num(row.total_cents),
    lineCount: row.purchase_order_lines?.[0]?.count ?? 0,
    createdByName: names.people.get(row.created_by) ?? null,
    createdAt: row.created_at,
  };
}

export async function listPurchaseOrders(
  db: Db,
  business: BusinessContext,
  query: ListPurchaseOrdersQuery,
): Promise<PurchaseOrderListDto> {
  // A branch the caller cannot use looks the same as one that does not exist.
  if (!(await branchIsVisible(db.userDb, business.businessId, query.branchId))) {
    throw new NotFoundError('Branch not found');
  }
  const { rows, total } = await loadPurchaseOrders(db.userDb, business.businessId, query);
  const names = await namesFor(db, business, rows);
  return {
    items: rows.map((row) => summarise(row, names)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getPurchaseOrder(
  db: Db,
  business: BusinessContext,
  purchaseOrderId: string,
): Promise<PurchaseOrderDetailDto> {
  const row = await loadPurchaseOrder(db.userDb, business.businessId, purchaseOrderId);
  if (!row) throw new NotFoundError('Purchase order not found');
  const [lines, names, received] = await Promise.all([
    loadPurchaseOrderLines(db.userDb, business.businessId, purchaseOrderId),
    namesFor(db, business, [row]),
    loadReceivedQuantities(db.userDb, business.businessId, purchaseOrderId),
  ]);
  const person = (id: string | null) => (id ? (names.people.get(id) ?? null) : null);
  return {
    ...summarise(row, names),
    version: row.version,
    supplierReference: row.supplier_reference,
    note: row.note,
    lines: lines.map((line) => ({
      lineNo: line.line_no,
      variantId: line.variant_id,
      description: line.description,
      sku: line.sku,
      unit: line.unit,
      quantity: num(line.quantity),
      unitCostCents: num(line.unit_cost_cents),
      lineTotalCents: num(line.line_total_cents),
      receivedQuantity: received.get(line.line_no) ?? 0,
    })),
    submittedByName: person(row.submitted_by),
    submittedAt: row.submitted_at,
    approvalRequired: row.approval_required,
    approvedByName: person(row.approved_by),
    approvedAt: row.approved_at,
    approvedOwn: row.approved_own,
    declinedByName: person(row.declined_by),
    declinedAt: row.declined_at,
    declineReason: row.decline_reason,
    cancelledByName: person(row.cancelled_by),
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
    closedByName: person(row.closed_by),
    closedAt: row.closed_at,
    closeReason: row.close_reason,
  };
}

/** Saves a new draft. The database prices the lines and totals the order. */
export async function createPurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreatePurchaseOrderBody,
): Promise<PurchaseOrderDetailDto> {
  const saved = await rpcSavePurchaseOrder(
    db.service,
    actorUserId,
    business.businessId,
    null,
    body,
  );
  return getPurchaseOrder(db, business, saved.purchaseOrderId);
}

export async function updatePurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
  body: UpdatePurchaseOrderBody,
): Promise<PurchaseOrderDetailDto> {
  await rpcSavePurchaseOrder(db.service, actorUserId, business.businessId, purchaseOrderId, body);
  return getPurchaseOrder(db, business, purchaseOrderId);
}

export async function submitPurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
  version: number,
): Promise<PurchaseOrderDetailDto> {
  await rpcSubmitPurchaseOrder(
    db.service,
    actorUserId,
    business.businessId,
    purchaseOrderId,
    version,
  );
  return getPurchaseOrder(db, business, purchaseOrderId);
}

export async function approvePurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
): Promise<PurchaseOrderDetailDto> {
  await rpcApprovePurchaseOrder(db.service, actorUserId, business.businessId, purchaseOrderId);
  return getPurchaseOrder(db, business, purchaseOrderId);
}

export async function declinePurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
  reason: string,
): Promise<PurchaseOrderDetailDto> {
  await rpcDeclinePurchaseOrder(
    db.service,
    actorUserId,
    business.businessId,
    purchaseOrderId,
    reason,
  );
  return getPurchaseOrder(db, business, purchaseOrderId);
}

export async function cancelPurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
  reason: string | undefined,
): Promise<PurchaseOrderDetailDto> {
  await rpcCancelPurchaseOrder(
    db.service,
    actorUserId,
    business.businessId,
    purchaseOrderId,
    reason,
  );
  return getPurchaseOrder(db, business, purchaseOrderId);
}

/** The rest of a part-received order will not arrive: close it, with a reason. */
export async function closePurchaseOrder(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  purchaseOrderId: string,
  reason: string,
): Promise<PurchaseOrderDetailDto> {
  await rpcClosePurchaseOrder(
    db.service,
    actorUserId,
    business.businessId,
    purchaseOrderId,
    reason,
  );
  return getPurchaseOrder(db, business, purchaseOrderId);
}

export async function getPurchasingSettings(
  db: Db,
  business: BusinessContext,
): Promise<PurchasingSettingsDto> {
  return { approvalThresholdCents: await loadApprovalThreshold(db.userDb, business.businessId) };
}

export async function updatePurchasingSettings(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  approvalThresholdCents: number,
): Promise<PurchasingSettingsDto> {
  const before = await loadApprovalThreshold(db.userDb, business.businessId);
  await upsertApprovalThreshold(db.service, business.businessId, approvalThresholdCents);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'purchasing.threshold_changed',
    entityType: 'purchasing_settings',
    entityId: business.businessId,
    metadata: { fromCents: before, toCents: approvalThresholdCents },
  });
  return { approvalThresholdCents };
}
