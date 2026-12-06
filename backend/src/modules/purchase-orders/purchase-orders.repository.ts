import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  CreatePurchaseOrderBody,
  ListPurchaseOrdersQuery,
  PurchaseOrderStatus,
  UpdatePurchaseOrderBody,
} from './purchase-orders.schema.js';

export interface PurchaseOrderRow {
  id: string;
  branch_id: string;
  supplier_id: string;
  po_number: string | null;
  status: PurchaseOrderStatus;
  expected_date: string | null;
  supplier_reference: string | null;
  note: string | null;
  total_cents: number | string;
  version: number;
  created_by: string;
  created_at: string;
  submitted_by: string | null;
  submitted_at: string | null;
  approval_required: boolean | null;
  approved_by: string | null;
  approved_at: string | null;
  approved_own: boolean | null;
  declined_by: string | null;
  declined_at: string | null;
  decline_reason: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  closed_by: string | null;
  closed_at: string | null;
  close_reason: string | null;
  purchase_order_lines?: Array<{ count: number }>;
}

export interface PurchaseOrderLineRow {
  line_no: number;
  variant_id: string;
  description: string;
  sku: string;
  unit: string;
  quantity: number | string;
  unit_cost_cents: number | string;
  line_total_cents: number | string;
}

const COLUMNS =
  'id, branch_id, supplier_id, po_number, status, expected_date, supplier_reference, note, total_cents, version, created_by, created_at, submitted_by, submitted_at, approval_required, approved_by, approved_at, approved_own, declined_by, declined_at, decline_reason, cancelled_by, cancelled_at, cancel_reason, closed_by, closed_at, close_reason';

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** A branch's purchase orders, newest first (Row Level Security applies). */
export async function loadPurchaseOrders(
  userDb: SupabaseClient,
  businessId: string,
  query: ListPurchaseOrdersQuery,
): Promise<{ rows: PurchaseOrderRow[]; total: number }> {
  let request = userDb
    .from('purchase_orders')
    .select(`${COLUMNS}, purchase_order_lines(count)`, { count: 'exact' })
    .eq('business_id', businessId)
    .eq('branch_id', query.branchId)
    .order('created_at', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status) request = request.eq('status', query.status);
  if (query.supplierId) request = request.eq('supplier_id', query.supplierId);
  if (query.query) request = request.ilike('po_number', `%${escapeLike(query.query)}%`);
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as unknown as PurchaseOrderRow[], total: count ?? 0 };
}

export async function loadPurchaseOrder(
  userDb: SupabaseClient,
  businessId: string,
  purchaseOrderId: string,
): Promise<PurchaseOrderRow | null> {
  const { data, error } = await userDb
    .from('purchase_orders')
    .select(`${COLUMNS}, purchase_order_lines(count)`)
    .eq('business_id', businessId)
    .eq('id', purchaseOrderId)
    .maybeSingle();
  throwIfError(error);
  return (data as unknown as PurchaseOrderRow | null) ?? null;
}

export async function loadPurchaseOrderLines(
  userDb: SupabaseClient,
  businessId: string,
  purchaseOrderId: string,
): Promise<PurchaseOrderLineRow[]> {
  const { data, error } = await userDb
    .from('purchase_order_lines')
    .select(
      'line_no, variant_id, description, sku, unit, quantity, unit_cost_cents, line_total_cents',
    )
    .eq('business_id', businessId)
    .eq('purchase_order_id', purchaseOrderId)
    .order('line_no');
  throwIfError(error);
  return (data ?? []) as PurchaseOrderLineRow[];
}

/**
 * How much of each line (by line number) has arrived: confirmed goods-received notes
 * only, since a draft count has not moved anything.
 */
export async function loadReceivedQuantities(
  userDb: SupabaseClient,
  businessId: string,
  purchaseOrderId: string,
): Promise<Map<number, number>> {
  const { data, error } = await userDb
    .from('goods_receipt_lines')
    .select(
      'quantity, purchase_order_lines!inner(line_no), goods_receipts!inner(status, purchase_order_id)',
    )
    .eq('business_id', businessId)
    .eq('goods_receipts.purchase_order_id', purchaseOrderId)
    .eq('goods_receipts.status', 'confirmed');
  throwIfError(error);
  const received = new Map<number, number>();
  for (const row of (data ?? []) as unknown as Array<{
    quantity: number | string;
    purchase_order_lines: { line_no: number };
  }>) {
    const lineNo = row.purchase_order_lines.line_no;
    received.set(lineNo, (received.get(lineNo) ?? 0) + Number(row.quantity));
  }
  return received;
}

export async function rpcClosePurchaseOrder(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  purchaseOrderId: string,
  reason: string,
): Promise<void> {
  const { error } = await service.rpc('close_purchase_order', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_po_id: purchaseOrderId,
    p_reason: reason,
  });
  throwIfError(error);
}

export async function loadSupplierNames(
  userDb: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await userDb
    .from('suppliers')
    .select('id, name')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  return new Map(((data ?? []) as Array<{ id: string; name: string }>).map((s) => [s.id, s.name]));
}

export async function loadApprovalThreshold(
  userDb: SupabaseClient,
  businessId: string,
): Promise<number> {
  const { data, error } = await userDb
    .from('purchasing_settings')
    .select('approval_threshold_cents')
    .eq('business_id', businessId)
    .maybeSingle();
  throwIfError(error);
  // The default until a manager changes it: R5 000 excluding VAT.
  return data
    ? Number((data as { approval_threshold_cents: number | string }).approval_threshold_cents)
    : 500000;
}

export async function upsertApprovalThreshold(
  service: SupabaseClient,
  businessId: string,
  cents: number,
): Promise<void> {
  const { error } = await service.from('purchasing_settings').upsert(
    {
      business_id: businessId,
      approval_threshold_cents: cents,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'business_id' },
  );
  throwIfError(error);
}

type Body = CreatePurchaseOrderBody | UpdatePurchaseOrderBody;

export async function rpcSavePurchaseOrder(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  purchaseOrderId: string | null,
  body: Body,
): Promise<{ purchaseOrderId: string; version: number; totalCents: number }> {
  const { data, error } = await service.rpc('save_purchase_order', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_po_id: purchaseOrderId,
    p_version: 'version' in body ? body.version : null,
    p_supplier_id: body.supplierId,
    p_branch_id: body.branchId,
    p_expected_date: body.expectedDate ?? null,
    p_reference: body.supplierReference ?? null,
    p_note: body.note ?? null,
    p_lines: body.lines,
  });
  throwIfError(error);
  const r = data as { purchaseOrderId: string; version: number; totalCents: number | string };
  return {
    purchaseOrderId: r.purchaseOrderId,
    version: r.version,
    totalCents: Number(r.totalCents),
  };
}

export async function rpcSubmitPurchaseOrder(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  purchaseOrderId: string,
  version: number,
): Promise<void> {
  const { error } = await service.rpc('submit_purchase_order', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_po_id: purchaseOrderId,
    p_version: version,
  });
  throwIfError(error);
}

export async function rpcApprovePurchaseOrder(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  purchaseOrderId: string,
): Promise<void> {
  const { error } = await service.rpc('approve_purchase_order', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_po_id: purchaseOrderId,
  });
  throwIfError(error);
}

export async function rpcDeclinePurchaseOrder(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  purchaseOrderId: string,
  reason: string,
): Promise<void> {
  const { error } = await service.rpc('decline_purchase_order', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_po_id: purchaseOrderId,
    p_reason: reason,
  });
  throwIfError(error);
}

export async function rpcCancelPurchaseOrder(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  purchaseOrderId: string,
  reason: string | undefined,
): Promise<void> {
  const { error } = await service.rpc('cancel_purchase_order', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_po_id: purchaseOrderId,
    p_reason: reason ?? null,
  });
  throwIfError(error);
}
