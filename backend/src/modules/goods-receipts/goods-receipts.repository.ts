import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  ConfirmReceiptResultDto,
  CreateReceiptBody,
  HistoryQuery,
  ListReceiptsQuery,
  ReceiptStatus,
  UpdateReceiptBody,
} from './goods-receipts.schema.js';

export interface ReceiptRow {
  id: string;
  branch_id: string;
  purchase_order_id: string;
  supplier_id: string;
  grn_number: string | null;
  status: ReceiptStatus;
  supplier_invoice_ref: string | null;
  supplier_invoice_total_cents: number | string | null;
  received_on: string;
  note: string | null;
  total_cost_cents: number | string;
  version: number;
  created_by: string;
  created_at: string;
  confirmed_by: string | null;
  confirmed_at: string | null;
  discarded_by: string | null;
  discarded_at: string | null;
  goods_receipt_lines?: Array<{ count: number }>;
}

export interface ReceiptLineRow {
  line_no: number;
  variant_id: string;
  description: string;
  sku: string;
  unit: string;
  quantity: number | string;
  unit_cost_cents: number | string;
  line_total_cents: number | string;
  update_cost: boolean;
  purchase_order_lines: { line_no: number; quantity: number | string } | null;
}

const COLUMNS =
  'id, branch_id, purchase_order_id, supplier_id, grn_number, status, supplier_invoice_ref, supplier_invoice_total_cents, received_on, note, total_cost_cents, version, created_by, created_at, confirmed_by, confirmed_at, discarded_by, discarded_at';

/** A branch's goods-received notes, newest first (Row Level Security applies). */
export async function loadReceipts(
  userDb: SupabaseClient,
  businessId: string,
  query: ListReceiptsQuery,
): Promise<{ rows: ReceiptRow[]; total: number }> {
  let request = userDb
    .from('goods_receipts')
    .select(`${COLUMNS}, goods_receipt_lines(count)`, { count: 'exact' })
    .eq('business_id', businessId)
    .eq('branch_id', query.branchId)
    .order('created_at', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status) request = request.eq('status', query.status);
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as unknown as ReceiptRow[], total: count ?? 0 };
}

/** The notes written against one purchase order, oldest first. */
export async function loadReceiptsForOrder(
  userDb: SupabaseClient,
  businessId: string,
  purchaseOrderId: string,
): Promise<ReceiptRow[]> {
  const { data, error } = await userDb
    .from('goods_receipts')
    .select(`${COLUMNS}, goods_receipt_lines(count)`)
    .eq('business_id', businessId)
    .eq('purchase_order_id', purchaseOrderId)
    .order('created_at');
  throwIfError(error);
  return (data ?? []) as unknown as ReceiptRow[];
}

export async function loadReceipt(
  userDb: SupabaseClient,
  businessId: string,
  receiptId: string,
): Promise<ReceiptRow | null> {
  const { data, error } = await userDb
    .from('goods_receipts')
    .select(`${COLUMNS}, goods_receipt_lines(count)`)
    .eq('business_id', businessId)
    .eq('id', receiptId)
    .maybeSingle();
  throwIfError(error);
  return (data as unknown as ReceiptRow | null) ?? null;
}

export async function loadReceiptLines(
  userDb: SupabaseClient,
  businessId: string,
  receiptId: string,
): Promise<ReceiptLineRow[]> {
  const { data, error } = await userDb
    .from('goods_receipt_lines')
    .select(
      'line_no, variant_id, description, sku, unit, quantity, unit_cost_cents, line_total_cents, update_cost, purchase_order_lines(line_no, quantity)',
    )
    .eq('business_id', businessId)
    .eq('goods_receipt_id', receiptId)
    .order('line_no');
  throwIfError(error);
  return (data ?? []) as unknown as ReceiptLineRow[];
}

export async function loadOrderNumbers(
  userDb: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await userDb
    .from('purchase_orders')
    .select('id, po_number')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ id: string; po_number: string | null }>).map((o) => [
      o.id,
      o.po_number,
    ]),
  );
}

export async function rpcSaveReceipt(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  receiptId: string | null,
  purchaseOrderId: string | null,
  body: CreateReceiptBody | UpdateReceiptBody,
): Promise<{ goodsReceiptId: string; version: number; totalCostCents: number }> {
  const { data, error } = await service.rpc('save_goods_receipt', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_grn_id: receiptId,
    p_version: 'version' in body ? body.version : null,
    p_po_id: purchaseOrderId,
    p_invoice_ref: body.supplierInvoiceRef ?? null,
    p_invoice_total: body.supplierInvoiceTotalCents ?? null,
    p_received_on: body.receivedOn ?? null,
    p_note: body.note ?? null,
    p_lines: body.lines,
  });
  throwIfError(error);
  const r = data as { goodsReceiptId: string; version: number; totalCostCents: number | string };
  return {
    goodsReceiptId: r.goodsReceiptId,
    version: r.version,
    totalCostCents: Number(r.totalCostCents),
  };
}

export async function rpcConfirmReceipt(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  receiptId: string,
  version: number,
): Promise<ConfirmReceiptResultDto> {
  const { data, error } = await service.rpc('confirm_goods_receipt', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_grn_id: receiptId,
    p_version: version,
  });
  throwIfError(error);
  const r = data as Record<string, string | number>;
  return {
    goodsReceiptId: String(r.goodsReceiptId),
    grnNumber: String(r.grnNumber),
    orderStatus: String(r.orderStatus),
    linesReceived: Number(r.linesReceived),
    costsUpdated: Number(r.costsUpdated),
  };
}

export async function rpcDiscardReceipt(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  receiptId: string,
): Promise<void> {
  const { error } = await service.rpc('discard_goods_receipt', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_grn_id: receiptId,
  });
  throwIfError(error);
}

export interface CostHistoryRow {
  id: string;
  old_cost_cents: number | string | null;
  new_cost_cents: number | string;
  source: 'initial' | 'manual' | 'purchase';
  goods_receipt_id: string | null;
  changed_by: string | null;
  created_at: string;
}

/** A product's cost history, newest first (Row Level Security: needs products.view_costs). */
export async function loadCostHistory(
  userDb: SupabaseClient,
  businessId: string,
  variantId: string,
  query: HistoryQuery,
): Promise<{ rows: CostHistoryRow[]; total: number }> {
  const { data, error, count } = await userDb
    .from('variant_cost_history')
    .select(
      'id, old_cost_cents, new_cost_cents, source, goods_receipt_id, changed_by, created_at',
      {
        count: 'exact',
      },
    )
    .eq('business_id', businessId)
    .eq('variant_id', variantId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as CostHistoryRow[], total: count ?? 0 };
}

export async function loadReceiptNumbers(
  userDb: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await userDb
    .from('goods_receipts')
    .select('id, grn_number')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ id: string; grn_number: string | null }>).map((g) => [
      g.id,
      g.grn_number,
    ]),
  );
}

export interface PurchaseHistoryRow {
  quantity: number | string;
  unit_cost_cents: number | string;
  goods_receipts: {
    id: string;
    grn_number: string;
    received_on: string;
    supplier_id: string;
    purchase_order_id: string;
  } | null;
}

/** What was bought of a product, newest first: confirmed notes only. */
export async function loadPurchaseHistory(
  userDb: SupabaseClient,
  businessId: string,
  variantId: string,
  query: HistoryQuery,
): Promise<{ rows: PurchaseHistoryRow[]; total: number }> {
  const { data, error, count } = await userDb
    .from('goods_receipt_lines')
    .select(
      'quantity, unit_cost_cents, goods_receipts!inner(id, grn_number, received_on, supplier_id, purchase_order_id, status, confirmed_at)',
      { count: 'exact' },
    )
    .eq('business_id', businessId)
    .eq('variant_id', variantId)
    .eq('goods_receipts.status', 'confirmed')
    .order('confirmed_at', { referencedTable: 'goods_receipts', ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as unknown as PurchaseHistoryRow[], total: count ?? 0 };
}

export async function variantExists(
  userDb: SupabaseClient,
  businessId: string,
  variantId: string,
): Promise<boolean> {
  const { data, error } = await userDb
    .from('product_variants')
    .select('id')
    .eq('business_id', businessId)
    .eq('id', variantId)
    .maybeSingle();
  throwIfError(error);
  return data !== null;
}
