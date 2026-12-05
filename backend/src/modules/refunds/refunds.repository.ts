import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import type { CreateRefundBody, RefundResultDto } from './refunds.schema.js';

export interface RefundRow {
  id: string;
  branch_id: string;
  sale_id: string;
  credit_number: string;
  kind: 'refund' | 'exchange';
  processed_by: string;
  reason: string;
  note: string | null;
  item_count: number;
  total_cents: number | string;
  vat_cents: number | string;
  rounding_cents: number;
  paid_out_cents: number | string;
  created_at: string;
}

export interface RefundItemRow {
  line_no: number;
  quantity: number | string;
  total_cents: number | string;
  vat_cents: number | string;
  restocked: boolean;
  sale_items: {
    description: string;
    sku: string;
    unit: string;
    unit_price_cents: number | string;
    vat_rate_bps: number;
    tax_treatment: 'standard' | 'zero_rated' | 'exempt';
  } | null;
}

export interface RefundPaymentRow {
  method: 'cash' | 'card';
  amount_cents: number | string;
  reference: string | null;
}

export async function loadRefund(
  userDb: SupabaseClient,
  businessId: string,
  refundId: string,
): Promise<RefundRow | null> {
  const { data, error } = await userDb
    .from('refunds')
    .select(
      'id, branch_id, sale_id, credit_number, kind, processed_by, reason, note, item_count, total_cents, vat_cents, rounding_cents, paid_out_cents, created_at',
    )
    .eq('business_id', businessId)
    .eq('id', refundId)
    .maybeSingle();
  throwIfError(error);
  return (data as RefundRow | null) ?? null;
}

export async function loadRefundItems(
  userDb: SupabaseClient,
  businessId: string,
  refundId: string,
): Promise<RefundItemRow[]> {
  const { data, error } = await userDb
    .from('refund_items')
    .select(
      'line_no, quantity, total_cents, vat_cents, restocked, sale_items(description, sku, unit, unit_price_cents, vat_rate_bps, tax_treatment)',
    )
    .eq('business_id', businessId)
    .eq('refund_id', refundId)
    .order('line_no');
  throwIfError(error);
  return (data ?? []) as unknown as RefundItemRow[];
}

export async function loadRefundPayments(
  userDb: SupabaseClient,
  businessId: string,
  refundId: string,
): Promise<RefundPaymentRow[]> {
  const { data, error } = await userDb
    .from('refund_payments')
    .select('method, amount_cents, reference')
    .eq('business_id', businessId)
    .eq('refund_id', refundId)
    .order('created_at')
    .order('method');
  throwIfError(error);
  return (data ?? []) as RefundPaymentRow[];
}

/** What create_refund returns (money as numbers or numeric strings, depending on the driver). */
interface RawRefundResult {
  refundId: string;
  creditNumber: string;
  saleId: string;
  totalCents: number | string;
  vatCents: number | string;
  roundingCents: number | string;
  paidOutCents: number | string;
  replayed?: boolean;
}

export async function rpcCreateRefund(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  saleId: string,
  body: CreateRefundBody,
): Promise<RefundResultDto> {
  const { data, error } = await service.rpc('create_refund', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_branch_id: body.branchId,
    p_sale_id: saleId,
    p_key: body.idempotencyKey,
    p_kind: body.kind,
    p_reason: body.reason,
    p_note: body.note ?? null,
    p_items: body.items,
    p_payments: body.payments,
  });
  throwIfError(error);
  const r = data as RawRefundResult;
  return {
    refundId: r.refundId,
    creditNumber: r.creditNumber,
    saleId: r.saleId,
    totalCents: Number(r.totalCents),
    vatCents: Number(r.vatCents),
    roundingCents: Number(r.roundingCents),
    paidOutCents: Number(r.paidOutCents),
    replayed: Boolean(r.replayed),
  };
}
