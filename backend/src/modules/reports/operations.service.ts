/* eslint-disable @typescript-eslint/no-explicit-any -- the reports are built by our own database functions; every figure is converted to a number below */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { numberCell, toCsvMixed, type NumberCell } from '../../core/csv/csv.js';
import { throwIfError } from '../../core/db/db-errors.js';
import type {
  PeriodReportQuery,
  ReconciliationDto,
  StockReportDto,
  StockReportExportQuery,
  StockReportQuery,
  VatAmountsDto,
  VatReportDto,
} from './operations.schema.js';

const n = (value: unknown): number => Number(value);
const nOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const rand = (cents: number): NumberCell => numberCell(cents / 100);
const maybeRand = (cents: number | null): NumberCell | string =>
  cents === null ? '' : rand(cents);
const qty = (units: number): NumberCell => numberCell(units, 3);

/** Stock on hand now, at cost and at the selling price. Cost is null without reports.view_costs. */
export async function stockReport(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: StockReportQuery,
): Promise<StockReportDto> {
  const { data, error } = await service.rpc('stock_valuation_report', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_branch_id: query.branchId ?? null,
  });
  throwIfError(error);
  const r = data as any;
  const value = (v: any) => ({
    units: n(v.units),
    costValueCents: nOrNull(v.costValueCents),
    retailValueCents: n(v.retailValueCents),
  });
  const t = r.totals;
  return {
    asOf: r.asOf,
    canSeeCosts: Boolean(r.canSeeCosts),
    totals: {
      ...value(t),
      linesInStock: n(t.linesInStock),
      negativeLines: n(t.negativeLines),
      negativeUnits: n(t.negativeUnits),
      noCostLines: nOrNull(t.noCostLines),
    },
    byBranch: r.byBranch.map((b: any) => ({ branchId: b.branchId, name: b.name, ...value(b) })),
    byCategory: r.byCategory.map((c: any) => ({
      categoryId: c.categoryId,
      name: c.name,
      ...value(c),
    })),
    topLines: r.topLines.map((l: any) => ({
      variantId: l.variantId,
      description: l.description,
      sku: l.sku,
      category: l.category,
      noCost: l.noCost === null || l.noCost === undefined ? null : Boolean(l.noCost),
      ...value(l),
    })),
  };
}

export async function stockReportCsv(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: StockReportExportQuery,
): Promise<string> {
  const { section, ...rest } = query;
  const report = await stockReport(service, actorUserId, business, rest);
  const costs = report.canSeeCosts;
  const costHead = costs ? ['Value at cost (R, excl. VAT)'] : [];
  const cost = (v: number | null) => (costs ? [maybeRand(v)] : []);
  const t = report.totals;

  switch (section) {
    case 'summary':
      return toCsvMixed([
        ['Measure', 'Value'],
        ['As of', report.asOf],
        ['Units in stock', qty(t.units)],
        ['Products in stock', t.linesInStock],
        ...(costs
          ? ([['Stock at cost (R, excl. VAT)', maybeRand(t.costValueCents)]] as Array<
              [string, NumberCell | string]
            >)
          : []),
        ['Stock at selling price (R, incl. VAT)', rand(t.retailValueCents)],
        ['Oversold products (negative stock)', t.negativeLines],
        ['Oversold units', qty(t.negativeUnits)],
      ]);
    case 'branches':
      return toCsvMixed([
        ['Branch', 'Units', ...costHead, 'Value at selling price (R, incl. VAT)'],
        ...report.byBranch.map((b) => [
          b.name,
          qty(b.units),
          ...cost(b.costValueCents),
          rand(b.retailValueCents),
        ]),
      ]);
    case 'categories':
      return toCsvMixed([
        ['Category', 'Units', ...costHead, 'Value at selling price (R, incl. VAT)'],
        ...report.byCategory.map((c) => [
          c.name,
          qty(c.units),
          ...cost(c.costValueCents),
          rand(c.retailValueCents),
        ]),
      ]);
    case 'products':
      return toCsvMixed([
        [
          'Product',
          'SKU',
          'Category',
          'Units',
          ...costHead,
          'Value at selling price (R, incl. VAT)',
        ],
        ...report.topLines.map((l) => [
          l.description,
          l.sku,
          l.category,
          qty(l.units),
          ...cost(l.costValueCents),
          rand(l.retailValueCents),
        ]),
      ]);
  }
}

const vatAmounts = (v: any): VatAmountsDto => ({
  salesInclCents: n(v.salesInclCents),
  salesVatCents: n(v.salesVatCents),
  refundsInclCents: n(v.refundsInclCents),
  refundsVatCents: n(v.refundsVatCents),
  netInclCents: n(v.netInclCents),
  netVatCents: n(v.netVatCents),
  netExclCents: n(v.netExclCents),
});

/** Output VAT by tax category and rate: a working summary, not a VAT201 return. */
export async function vatReport(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: PeriodReportQuery,
): Promise<VatReportDto> {
  const { data, error } = await service.rpc('vat_report', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_branch_id: query.branchId ?? null,
    p_from: query.from,
    p_to: query.to,
  });
  throwIfError(error);
  const r = data as any;
  return {
    period: r.period,
    totals: vatAmounts(r.totals),
    byRate: r.byRate.map((row: any) => ({
      category: row.category,
      treatment: row.treatment,
      rateBps: n(row.rateBps),
      ...vatAmounts(row),
    })),
  };
}

const percent = (bps: number): string => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;

export async function vatReportCsv(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: PeriodReportQuery,
): Promise<string> {
  const report = await vatReport(service, actorUserId, business, query);
  const row = (label: string, treatment: string, rate: string, v: VatAmountsDto) => [
    label,
    treatment,
    rate,
    rand(v.salesInclCents),
    rand(v.salesVatCents),
    rand(v.refundsInclCents),
    rand(v.refundsVatCents),
    rand(v.netInclCents),
    rand(v.netVatCents),
    rand(v.netExclCents),
  ];
  return toCsvMixed([
    [
      'Tax category',
      'Treatment',
      'Rate',
      'Sales incl. VAT (R)',
      'VAT on sales (R)',
      'Refunds incl. VAT (R)',
      'VAT on refunds (R)',
      'Net incl. VAT (R)',
      'Net VAT (R)',
      'Net excl. VAT (R)',
    ],
    ...report.byRate.map((r) => row(r.category, r.treatment, percent(r.rateBps), r)),
    row('Total', '', '', report.totals),
  ]);
}

/** Shifts opened in a period with expected, counted and the difference. */
export async function registerReconciliation(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: PeriodReportQuery,
): Promise<ReconciliationDto> {
  const { data, error } = await service.rpc('register_reconciliation', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_branch_id: query.branchId ?? null,
    p_from: query.from,
    p_to: query.to,
  });
  throwIfError(error);
  const r = data as any;
  const t = r.totals;
  return {
    period: r.period,
    totals: {
      shifts: n(t.shifts),
      openShifts: n(t.openShifts),
      closedShifts: n(t.closedShifts),
      balancedShifts: n(t.balancedShifts),
      overCents: n(t.overCents),
      shortCents: n(t.shortCents),
      netVarianceCents: n(t.netVarianceCents),
      flaggedShifts: n(t.flaggedShifts),
      awaitingReview: n(t.awaitingReview),
    },
    truncated: Boolean(r.truncated),
    shifts: r.shifts.map((s: any) => ({
      shiftId: s.shiftId,
      registerId: s.registerId,
      registerName: s.registerName,
      branchId: s.branchId,
      branchName: s.branchName,
      openedBy: s.openedBy,
      openedAt: s.openedAt,
      closedBy: s.closedBy,
      closedAt: s.closedAt,
      status: s.status,
      openingFloatCents: n(s.openingFloatCents),
      cashSalesCents: n(s.cashSalesCents),
      cardSalesCents: n(s.cardSalesCents),
      cashRefundsCents: n(s.cashRefundsCents),
      cardRefundsCents: n(s.cardRefundsCents),
      cashInCents: n(s.cashInCents),
      cashOutCents: n(s.cashOutCents),
      expectedCents: n(s.expectedCents),
      countedCents: nOrNull(s.countedCents),
      varianceCents: nOrNull(s.varianceCents),
      varianceReason: s.varianceReason ?? null,
      reviewRequired: Boolean(s.reviewRequired),
      reviewed: Boolean(s.reviewed),
      reviewedBy: s.reviewedBy ?? '',
    })),
  };
}

export async function registerReconciliationCsv(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: PeriodReportQuery,
): Promise<string> {
  const report = await registerReconciliation(service, actorUserId, business, query);
  return toCsvMixed([
    [
      'Opened',
      'Closed',
      'Branch',
      'Register',
      'Opened by',
      'Closed by',
      'Status',
      'Opening float (R)',
      'Cash sales (R)',
      'Card sales (R)',
      'Cash refunds (R)',
      'Cash in (R)',
      'Cash out and payouts (R)',
      'Expected cash (R)',
      'Counted cash (R)',
      'Difference (R)',
      'Reason for difference',
      'Needs review',
      'Reviewed',
    ],
    ...report.shifts.map((s) => [
      s.openedAt,
      s.closedAt ?? '',
      s.branchName,
      s.registerName,
      s.openedBy,
      s.closedBy,
      s.status,
      rand(s.openingFloatCents),
      rand(s.cashSalesCents),
      rand(s.cardSalesCents),
      rand(s.cashRefundsCents),
      rand(s.cashInCents),
      rand(s.cashOutCents),
      rand(s.expectedCents),
      maybeRand(s.countedCents),
      maybeRand(s.varianceCents),
      s.varianceReason ?? '',
      s.reviewRequired ? 'yes' : 'no',
      s.reviewRequired ? (s.reviewed ? 'yes' : 'no') : '',
    ]),
  ]);
}
