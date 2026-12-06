import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  CreateSaleBody,
  ListSalesQuery,
  ReceiptHeaderDto,
  SaleResultDto,
} from './sales.schema.js';

export interface SaleRow {
  id: string;
  invoice_number: string;
  branch_id: string;
  cashier_user_id: string;
  status: 'completed';
  created_at: string;
  item_count: number;
  subtotal_cents: number | string;
  discount_cents: number | string;
  total_cents: number | string;
  vat_cents: number | string;
  rounding_cents: number;
  amount_due_cents: number | string;
  change_cents: number | string;
  discount_reason: string | null;
  note: string | null;
}

export interface SaleItemRow {
  line_no: number;
  variant_id: string;
  description: string;
  sku: string;
  unit: string;
  quantity: number | string;
  unit_price_cents: number | string;
  gross_cents: number | string;
  discount_cents: number | string;
  total_cents: number | string;
  vat_cents: number | string;
  vat_rate_bps: number;
  tax_treatment: 'standard' | 'zero_rated' | 'exempt';
  tax_category_name: string;
}

export interface SalePaymentRow {
  method: 'cash' | 'card';
  amount_cents: number | string;
  tendered_cents: number | string | null;
  change_cents: number | string | null;
  reference: string | null;
  created_at: string;
}

const SALE_COLUMNS =
  'id, invoice_number, branch_id, cashier_user_id, status, created_at, item_count, subtotal_cents, discount_cents, total_cents, vat_cents, rounding_cents, amount_due_cents, change_cents, discount_reason, note';

/** The instants a date filter turns into (already resolved in the business's time zone). */
export interface SalesWindow {
  /** Include sales at or after this instant. */
  since?: string;
  /** Include sales strictly before this instant. */
  until?: string;
}

/** Sales at a branch, newest first (Row Level Security applies). */
export async function loadSales(
  userDb: SupabaseClient,
  businessId: string,
  query: ListSalesQuery,
  window: SalesWindow = {},
): Promise<{ rows: SaleRow[]; total: number }> {
  let request = userDb
    .from('sales')
    .select(SALE_COLUMNS, { count: 'exact' })
    .eq('business_id', businessId)
    .eq('branch_id', query.branchId)
    .order('created_at', { ascending: false })
    .order('invoice_seq', { ascending: false })
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (window.since) request = request.gte('created_at', window.since);
  if (window.until) request = request.lt('created_at', window.until);
  if (query.cashierId) request = request.eq('cashier_user_id', query.cashierId);
  if (query.query) {
    // Match part of an invoice number; escape the characters LIKE treats specially.
    request = request.ilike(
      'invoice_number',
      `%${query.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
    );
  }
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as SaleRow[], total: count ?? 0 };
}

export async function loadSale(
  userDb: SupabaseClient,
  businessId: string,
  saleId: string,
): Promise<SaleRow | null> {
  const { data, error } = await userDb
    .from('sales')
    .select(SALE_COLUMNS)
    .eq('business_id', businessId)
    .eq('id', saleId)
    .maybeSingle();
  throwIfError(error);
  return (data as SaleRow | null) ?? null;
}

export async function loadSaleItems(
  userDb: SupabaseClient,
  businessId: string,
  saleId: string,
): Promise<SaleItemRow[]> {
  const { data, error } = await userDb
    .from('sale_items')
    .select(
      'line_no, variant_id, description, sku, unit, quantity, unit_price_cents, gross_cents, discount_cents, total_cents, vat_cents, vat_rate_bps, tax_treatment, tax_category_name',
    )
    .eq('business_id', businessId)
    .eq('sale_id', saleId)
    .order('line_no');
  throwIfError(error);
  return (data ?? []) as SaleItemRow[];
}

export async function loadSalePayments(
  userDb: SupabaseClient,
  businessId: string,
  saleId: string,
): Promise<SalePaymentRow[]> {
  const { data, error } = await userDb
    .from('sale_payments')
    .select('method, amount_cents, tendered_cents, change_cents, reference, created_at')
    .eq('business_id', businessId)
    .eq('sale_id', saleId)
    .order('created_at')
    .order('method');
  throwIfError(error);
  return (data ?? []) as SalePaymentRow[];
}

export async function loadBranchNames(
  service: SupabaseClient,
  businessId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await service
    .from('branches')
    .select('id, name')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(error);
  return new Map(((data ?? []) as Array<{ id: string; name: string }>).map((b) => [b.id, b.name]));
}

export interface RefundRow {
  id: string;
  sale_id: string;
  credit_number: string;
  kind: 'refund' | 'exchange';
  total_cents: number | string;
  paid_out_cents: number | string;
  reason: string;
  processed_by: string;
  created_at: string;
}

/** The refunds made against these sales, oldest first (Row Level Security applies). */
export async function loadRefundsForSales(
  userDb: SupabaseClient,
  businessId: string,
  saleIds: string[],
): Promise<RefundRow[]> {
  if (saleIds.length === 0) return [];
  const { data, error } = await userDb
    .from('refunds')
    .select(
      'id, sale_id, credit_number, kind, total_cents, paid_out_cents, reason, processed_by, created_at',
    )
    .eq('business_id', businessId)
    .in('sale_id', saleIds)
    .order('created_at');
  throwIfError(error);
  return (data ?? []) as RefundRow[];
}

/** How much of each line (by line number) the given refunds took back. */
export async function loadRefundedQuantities(
  userDb: SupabaseClient,
  businessId: string,
  refundIds: string[],
): Promise<Map<number, number>> {
  const quantities = new Map<number, number>();
  if (refundIds.length === 0) return quantities;
  const { data, error } = await userDb
    .from('refund_items')
    .select('line_no, quantity')
    .eq('business_id', businessId)
    .in('refund_id', refundIds);
  throwIfError(error);
  for (const row of (data ?? []) as Array<{ line_no: number; quantity: number | string }>) {
    quantities.set(row.line_no, (quantities.get(row.line_no) ?? 0) + Number(row.quantity));
  }
  return quantities;
}

/** Money already sent back to cards for these refunds. */
export async function loadCardRefundedCents(
  userDb: SupabaseClient,
  businessId: string,
  refundIds: string[],
): Promise<number> {
  if (refundIds.length === 0) return 0;
  const { data, error } = await userDb
    .from('refund_payments')
    .select('amount_cents')
    .eq('business_id', businessId)
    .eq('method', 'card')
    .in('refund_id', refundIds);
  throwIfError(error);
  return ((data ?? []) as Array<{ amount_cents: number | string }>).reduce(
    (sum, row) => sum + Number(row.amount_cents),
    0,
  );
}

export async function loadBusinessTimezone(
  service: SupabaseClient,
  businessId: string,
): Promise<string> {
  const { data, error } = await service
    .from('businesses')
    .select('timezone')
    .eq('id', businessId)
    .maybeSingle();
  throwIfError(error);
  return (data as { timezone: string } | null)?.timezone ?? 'Africa/Johannesburg';
}

/**
 * What the top of a receipt says. Read with the service client, but only for
 * the business and branch the server has already verified for this request.
 */
export async function loadReceiptHeader(
  service: SupabaseClient,
  businessId: string,
  branchId: string,
): Promise<ReceiptHeaderDto> {
  const [business, branch] = await Promise.all([
    service
      .from('businesses')
      .select('name, vat_number, timezone')
      .eq('id', businessId)
      .maybeSingle(),
    service
      .from('branches')
      .select('address, phone')
      .eq('business_id', businessId)
      .eq('id', branchId)
      .maybeSingle(),
  ]);
  throwIfError(business.error);
  throwIfError(branch.error);
  const b = business.data as { name: string; vat_number: string | null; timezone: string } | null;
  const r = branch.data as { address: string | null; phone: string | null } | null;
  return {
    businessName: b?.name ?? '',
    vatNumber: b?.vat_number ?? null,
    branchAddress: r?.address ?? null,
    branchPhone: r?.phone ?? null,
    timezone: b?.timezone ?? 'Africa/Johannesburg',
  };
}

/** Names come through the caller's client, so they only see who RLS allows. */
export async function loadPersonNames(
  userDb: SupabaseClient,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await userDb.from('profiles').select('id, full_name').in('id', userIds);
  throwIfError(error);
  return new Map(
    ((data ?? []) as Array<{ id: string; full_name: string }>).map((p) => [p.id, p.full_name]),
  );
}

/** What create_sale returns (money as numbers or numeric strings, depending on the driver). */
interface RawSaleResult {
  saleId: string;
  invoiceNumber: string;
  totalCents: number | string;
  vatCents: number | string;
  roundingCents: number | string;
  amountDueCents: number | string;
  changeCents: number | string;
  negativeStock?: Array<{ variantId: string; description: string; quantityAfter: number | string }>;
  replayed?: boolean;
  loyalty?: { earned: number; redeemed: number; balance: number };
}

export async function rpcCreateSale(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  body: CreateSaleBody,
): Promise<SaleResultDto> {
  const { data, error } = await service.rpc('create_sale_for_customer', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_branch_id: body.branchId,
    p_key: body.idempotencyKey,
    p_items: body.items,
    p_discount: body.discount ?? null,
    p_payments: body.payments,
    p_note: body.note ?? null,
    p_customer_id: body.customerId ?? null,
    p_reward_id: body.rewardId ?? null,
  });
  throwIfError(error);
  const r = data as RawSaleResult;
  return {
    saleId: r.saleId,
    invoiceNumber: r.invoiceNumber,
    totalCents: Number(r.totalCents),
    vatCents: Number(r.vatCents),
    roundingCents: Number(r.roundingCents),
    amountDueCents: Number(r.amountDueCents),
    changeCents: Number(r.changeCents),
    negativeStock: (r.negativeStock ?? []).map((n) => ({
      variantId: n.variantId,
      description: n.description,
      quantityAfter: Number(n.quantityAfter),
    })),
    replayed: Boolean(r.replayed),
    loyalty: r.loyalty
      ? {
          earned: Number(r.loyalty.earned),
          redeemed: Number(r.loyalty.redeemed),
          balance: Number(r.loyalty.balance),
        }
      : null,
  };
}

/** The customer a sale was for, by name only (the link is fixed with the sale). */
export async function loadSaleCustomer(
  service: SupabaseClient,
  businessId: string,
  saleId: string,
): Promise<{ id: string; name: string; anonymised: boolean; loyaltyPoints: number | null } | null> {
  const link = await service
    .from('sale_customers')
    .select('customer_id')
    .eq('business_id', businessId)
    .eq('sale_id', saleId)
    .maybeSingle();
  throwIfError(link.error);
  if (!link.data) return null;
  const customerId = (link.data as { customer_id: string }).customer_id;
  const { data, error } = await service
    .from('customers')
    .select('id, name, anonymised_at, loyalty_enrolled_at, loyalty_points')
    .eq('business_id', businessId)
    .eq('id', customerId)
    .maybeSingle();
  throwIfError(error);
  if (!data) return null;
  const c = data as {
    id: string;
    name: string;
    anonymised_at: string | null;
    loyalty_enrolled_at: string | null;
    loyalty_points: number;
  };
  return {
    id: c.id,
    name: c.name,
    anonymised: c.anonymised_at !== null,
    loyaltyPoints: c.loyalty_enrolled_at ? c.loyalty_points : null,
  };
}
