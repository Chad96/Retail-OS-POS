import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import {
  loadBranchNames,
  loadPersonNames,
  loadReceiptHeader,
  loadSale,
} from '../sales/sales.repository.js';
import {
  loadRefund,
  loadRefundItems,
  loadRefundPayments,
  rpcCreateRefund,
} from './refunds.repository.js';
import type { CreateRefundBody, RefundDetailDto, RefundResultDto } from './refunds.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const num = (value: number | string): number => Number(value);

/**
 * Refunds a sale. The database works out every amount from what the customer
 * actually paid, puts returned stock back, numbers the credit note and records
 * who did it and why, all in one transaction.
 */
export function createRefund(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  saleId: string,
  body: CreateRefundBody,
): Promise<RefundResultDto> {
  return rpcCreateRefund(db.service, actorUserId, business.businessId, saleId, body);
}

/** A credit note, as it is read or printed. Amounts are exactly what was stored. */
export async function getRefund(
  db: Db,
  business: BusinessContext,
  refundId: string,
): Promise<RefundDetailDto> {
  const row = await loadRefund(db.userDb, business.businessId, refundId);
  if (!row) throw new NotFoundError('Refund not found');

  const [items, payments, branches, people, receipt, sale] = await Promise.all([
    loadRefundItems(db.userDb, business.businessId, refundId),
    loadRefundPayments(db.userDb, business.businessId, refundId),
    loadBranchNames(db.service, business.businessId, [row.branch_id]),
    loadPersonNames(db.userDb, [row.processed_by]),
    loadReceiptHeader(db.service, business.businessId, row.branch_id),
    loadSale(db.userDb, business.businessId, row.sale_id),
  ]);

  // VAT grouped by rate, as the credit note shows it: pure addition of what was stored.
  const groups = new Map<string, RefundDetailDto['vatSummary'][number]>();
  for (const item of items) {
    const snapshot = item.sale_items;
    if (!snapshot) continue;
    const key = `${snapshot.vat_rate_bps}:${snapshot.tax_treatment}`;
    const group = groups.get(key) ?? {
      rateBps: snapshot.vat_rate_bps,
      treatment: snapshot.tax_treatment,
      exclusiveCents: 0,
      vatCents: 0,
      inclusiveCents: 0,
    };
    group.inclusiveCents += num(item.total_cents);
    group.vatCents += num(item.vat_cents);
    group.exclusiveCents += num(item.total_cents) - num(item.vat_cents);
    groups.set(key, group);
  }

  return {
    id: row.id,
    creditNumber: row.credit_number,
    kind: row.kind,
    saleId: row.sale_id,
    invoiceNumber: sale?.invoice_number ?? '',
    branch: { id: row.branch_id, name: branches.get(row.branch_id) ?? '' },
    processedByName: people.get(row.processed_by) ?? null,
    createdAt: row.created_at,
    reason: row.reason,
    note: row.note,
    itemCount: row.item_count,
    totalCents: num(row.total_cents),
    vatCents: num(row.vat_cents),
    roundingCents: row.rounding_cents,
    paidOutCents: num(row.paid_out_cents),
    receipt,
    items: items.map((item) => ({
      lineNo: item.line_no,
      description: item.sale_items?.description ?? '',
      sku: item.sale_items?.sku ?? '',
      unit: item.sale_items?.unit ?? 'each',
      quantity: num(item.quantity),
      unitPriceCents: num(item.sale_items?.unit_price_cents ?? 0),
      totalCents: num(item.total_cents),
      vatCents: num(item.vat_cents),
      vatRateBps: item.sale_items?.vat_rate_bps ?? 0,
      taxTreatment: item.sale_items?.tax_treatment ?? 'standard',
      restocked: item.restocked,
    })),
    payments: payments.map((payment) => ({
      method: payment.method,
      amountCents: num(payment.amount_cents),
      reference: payment.reference,
    })),
    vatSummary: [...groups.values()].sort((a, b) => b.rateBps - a.rateBps),
  };
}
