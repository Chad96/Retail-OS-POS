import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { NotFoundError, ValidationError } from '../../core/errors/app-error.js';
import { localDayEnd, localDayStart } from '../../core/time/local-day.js';
import { loadSaleLoyalty } from '../loyalty/loyalty.repository.js';
import { branchIsVisible } from '../stock/stock.repository.js';
import {
  loadBranchNames,
  loadBusinessTimezone,
  loadCardRefundedCents,
  loadPersonNames,
  loadRefundedQuantities,
  loadRefundsForSales,
  loadReceiptHeader,
  loadSale,
  loadSaleCustomer,
  loadSaleItems,
  loadSalePayments,
  loadSales,
  rpcCreateSale,
  type SaleRow,
  type SalesWindow,
} from './sales.repository.js';
import type {
  CreateSaleBody,
  ListSalesQuery,
  SaleDetailDto,
  SaleListDto,
  SaleSummaryDto,
  VatSummaryLineDto,
} from './sales.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const num = (value: number | string): number => Number(value);
const numOrNull = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

function summarise(
  row: SaleRow,
  branches: Map<string, string>,
  people: Map<string, string>,
  refundedCents = 0,
): SaleSummaryDto {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    branch: { id: row.branch_id, name: branches.get(row.branch_id) ?? '' },
    cashierName: people.get(row.cashier_user_id) ?? null,
    createdAt: row.created_at,
    itemCount: row.item_count,
    totalCents: num(row.total_cents),
    amountDueCents: num(row.amount_due_cents),
    vatCents: num(row.vat_cents),
    refundedCents,
  };
}

/** Records a sale. The database prices it, applies VAT and discounts, takes the payment and the stock. */
export function createSale(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateSaleBody,
) {
  return rpcCreateSale(db.service, actorUserId, business.businessId, body);
}

export async function listSales(
  db: Db,
  business: BusinessContext,
  query: ListSalesQuery,
): Promise<SaleListDto> {
  // A branch the caller cannot use looks the same as one that does not exist.
  if (!(await branchIsVisible(db.userDb, business.businessId, query.branchId))) {
    throw new NotFoundError('Branch not found');
  }
  if (query.from && query.to && query.from > query.to) {
    throw new ValidationError('The start date is after the end date');
  }
  const window: SalesWindow = {};
  if (query.from || query.to) {
    // "5 December" means 5 December where the shop is, not in UTC.
    const timezone = await loadBusinessTimezone(db.service, business.businessId);
    if (query.from) window.since = localDayStart(query.from, timezone);
    if (query.to) window.until = localDayEnd(query.to, timezone);
  }
  const { rows, total } = await loadSales(db.userDb, business.businessId, query, window);
  const [branches, people, refunds] = await Promise.all([
    loadBranchNames(db.service, business.businessId, [...new Set(rows.map((r) => r.branch_id))]),
    loadPersonNames(db.userDb, [...new Set(rows.map((r) => r.cashier_user_id))]),
    loadRefundsForSales(
      db.userDb,
      business.businessId,
      rows.map((r) => r.id),
    ),
  ]);
  const refundedBySale = new Map<string, number>();
  for (const refund of refunds) {
    refundedBySale.set(
      refund.sale_id,
      (refundedBySale.get(refund.sale_id) ?? 0) + num(refund.total_cents),
    );
  }
  return {
    items: rows.map((row) => summarise(row, branches, people, refundedBySale.get(row.id) ?? 0)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getSale(
  db: Db,
  business: BusinessContext,
  saleId: string,
): Promise<SaleDetailDto> {
  const row = await loadSale(db.userDb, business.businessId, saleId);
  if (!row) throw new NotFoundError('Sale not found');

  const [items, payments, branches, people, receipt, refundRows, customer, loyaltyRows] =
    await Promise.all([
      loadSaleItems(db.userDb, business.businessId, saleId),
      loadSalePayments(db.userDb, business.businessId, saleId),
      loadBranchNames(db.service, business.businessId, [row.branch_id]),
      loadPersonNames(db.userDb, [row.cashier_user_id]),
      loadReceiptHeader(db.service, business.businessId, row.branch_id),
      loadRefundsForSales(db.userDb, business.businessId, [saleId]),
      business.permissions.has('customers.view')
        ? loadSaleCustomer(db.service, business.businessId, saleId)
        : Promise.resolve(null),
      business.permissions.has('loyalty.view')
        ? loadSaleLoyalty(db.service, business.businessId, saleId)
        : Promise.resolve([]),
    ]);
  const refundIds = refundRows.map((r) => r.id);
  const [refundedQuantities, cardRefunded, refunderNames] = await Promise.all([
    loadRefundedQuantities(db.userDb, business.businessId, refundIds),
    loadCardRefundedCents(db.userDb, business.businessId, refundIds),
    loadPersonNames(db.userDb, [...new Set(refundRows.map((r) => r.processed_by))]),
  ]);
  const cardPaid = payments
    .filter((p) => p.method === 'card')
    .reduce((sum, p) => sum + num(p.amount_cents), 0);
  const refundedCents = refundRows.reduce((sum, r) => sum + num(r.total_cents), 0);

  // VAT grouped by rate, as a tax invoice shows it. Pure addition of the amounts
  // the database already stored: nothing is recalculated here.
  const groups = new Map<string, VatSummaryLineDto>();
  for (const item of items) {
    const key = `${item.vat_rate_bps}:${item.tax_treatment}`;
    const group = groups.get(key) ?? {
      rateBps: item.vat_rate_bps,
      treatment: item.tax_treatment,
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
    ...summarise(row, branches, people, refundedCents),
    customer: customer
      ? { id: customer.id, name: customer.name, anonymised: customer.anonymised }
      : null,
    loyalty: summariseLoyalty(loyaltyRows, customer?.loyaltyPoints ?? null),
    receipt,
    refunds: refundRows.map((r) => ({
      id: r.id,
      creditNumber: r.credit_number,
      kind: r.kind,
      createdAt: r.created_at,
      totalCents: num(r.total_cents),
      paidOutCents: num(r.paid_out_cents),
      reason: r.reason,
      processedByName: refunderNames.get(r.processed_by) ?? null,
    })),
    refundableCardCents: Math.max(0, cardPaid - cardRefunded),
    status: row.status,
    subtotalCents: num(row.subtotal_cents),
    discountCents: num(row.discount_cents),
    roundingCents: row.rounding_cents,
    changeCents: num(row.change_cents),
    discountReason: row.discount_reason,
    note: row.note,
    items: items.map((item) => ({
      lineNo: item.line_no,
      variantId: item.variant_id,
      description: item.description,
      sku: item.sku,
      unit: item.unit,
      quantity: num(item.quantity),
      unitPriceCents: num(item.unit_price_cents),
      grossCents: num(item.gross_cents),
      discountCents: num(item.discount_cents),
      totalCents: num(item.total_cents),
      vatCents: num(item.vat_cents),
      vatRateBps: item.vat_rate_bps,
      taxTreatment: item.tax_treatment,
      taxCategoryName: item.tax_category_name,
      refundedQuantity: refundedQuantities.get(item.line_no) ?? 0,
    })),
    payments: payments.map((payment) => ({
      method: payment.method,
      amountCents: num(payment.amount_cents),
      tenderedCents: numOrNull(payment.tendered_cents),
      changeCents: numOrNull(payment.change_cents),
      reference: payment.reference,
    })),
    vatSummary: [...groups.values()].sort((a, b) => b.rateBps - a.rateBps),
  };
}

function summariseLoyalty(
  rows: Array<{ points: number; reason: string; note: string | null }>,
  balance: number | null,
): { earned: number; redeemed: number; rewardName: string | null; balance: number | null } | null {
  if (rows.length === 0) return null;
  let earned = 0;
  let redeemed = 0;
  let rewardName: string | null = null;
  for (const row of rows) {
    if (row.reason === 'earn') earned += row.points;
    if (row.reason === 'redeem') {
      redeemed += -row.points;
      rewardName = row.note;
    }
  }
  return { earned, redeemed, rewardName, balance };
}
