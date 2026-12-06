/* eslint-disable @typescript-eslint/no-explicit-any -- the report is built by our own database function; every figure is converted to a number below */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { numberCell, toCsvMixed, type NumberCell } from '../../core/csv/csv.js';
import { throwIfError } from '../../core/db/db-errors.js';
import type {
  ReportProductDto,
  SalesReportDto,
  SalesReportExportQuery,
  SalesReportQuery,
} from './reports.schema.js';

/** Numbers can arrive as strings from the database driver; money and counts are always whole. */
const n = (value: unknown): number => Number(value);
const nOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

/** The report, worked out by the database. This only reshapes numbers and checks nothing itself. */
export async function salesReport(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: SalesReportQuery,
): Promise<SalesReportDto> {
  const { data, error } = await service.rpc('sales_report', {
    p_actor: actorUserId,
    p_business_id: business.businessId,
    p_branch_id: query.branchId ?? null,
    p_from: query.from,
    p_to: query.to,
    p_group: query.group,
  });
  throwIfError(error);
  const r = data as any;
  const product = (p: any): ReportProductDto => ({
    variantId: p.variantId,
    description: p.description,
    sku: p.sku,
    category: p.category,
    units: n(p.units),
    netSalesCents: n(p.netSalesCents),
    netExVatCents: n(p.netExVatCents),
    grossProfitCents: nOrNull(p.grossProfitCents),
  });
  const t = r.totals;
  return {
    period: r.period,
    canSeeCosts: Boolean(r.canSeeCosts),
    totals: {
      salesCount: n(t.salesCount),
      refundCount: n(t.refundCount),
      grossSalesCents: n(t.grossSalesCents),
      refundsCents: n(t.refundsCents),
      netSalesCents: n(t.netSalesCents),
      vatCents: n(t.vatCents),
      netExVatCents: n(t.netExVatCents),
      unitsSold: n(t.unitsSold),
      discountsCents: n(t.discountsCents),
      cashRoundingCents: n(t.cashRoundingCents),
      averageSaleCents: n(t.averageSaleCents),
      cogsCents: nOrNull(t.cogsCents),
      grossProfitCents: nOrNull(t.grossProfitCents),
      marginBps: nOrNull(t.marginBps),
      zeroCostLines: nOrNull(t.zeroCostLines),
    },
    series: r.series.map((p: any) => ({
      start: p.start,
      salesCount: n(p.salesCount),
      netSalesCents: n(p.netSalesCents),
      netExVatCents: n(p.netExVatCents),
      grossProfitCents: nOrNull(p.grossProfitCents),
    })),
    byPayment: r.byPayment.map((p: any) => ({
      method: p.method,
      receivedCents: n(p.receivedCents),
      refundedCents: n(p.refundedCents),
      netCents: n(p.netCents),
    })),
    byCategory: r.byCategory.map((c: any) => ({
      categoryId: c.categoryId,
      name: c.name,
      units: n(c.units),
      netSalesCents: n(c.netSalesCents),
      netExVatCents: n(c.netExVatCents),
      grossProfitCents: nOrNull(c.grossProfitCents),
    })),
    byEmployee: r.byEmployee.map((e: any) => ({
      userId: e.userId,
      name: e.name,
      salesCount: n(e.salesCount),
      netSalesCents: n(e.netSalesCents),
    })),
    byBranch: r.byBranch.map((b: any) => ({
      branchId: b.branchId,
      name: b.name,
      salesCount: n(b.salesCount),
      netSalesCents: n(b.netSalesCents),
      netExVatCents: n(b.netExVatCents),
      grossProfitCents: nOrNull(b.grossProfitCents),
    })),
    bestProducts: r.bestProducts.map(product),
    slowProducts: r.slowProducts.map(product),
  };
}

/** Whole cents as rand with a dot and two decimals, for a spreadsheet: 123456 -> 1234.56. */
const rand = (cents: number): NumberCell => numberCell(cents / 100);
const maybeRand = (cents: number | null): NumberCell | string =>
  cents === null ? '' : rand(cents);

/** One section of the report as a CSV file. Costs and profit are left blank without the permission. */
export async function salesReportCsv(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  query: SalesReportExportQuery,
): Promise<string> {
  const { section, ...rest } = query;
  const report = await salesReport(service, actorUserId, business, rest);
  const costs = report.canSeeCosts;
  const profit = (v: number | null) => (costs ? [maybeRand(v)] : []);
  const profitHead = costs ? ['Gross profit (R)'] : [];
  const t = report.totals;

  switch (section) {
    case 'summary':
      return toCsvMixed([
        ['Measure', 'Value'],
        ['From', report.period.from],
        ['To', report.period.to],
        ['Sales', t.salesCount],
        ['Refunds', t.refundCount],
        ['Gross sales (R, incl. VAT)', rand(t.grossSalesCents)],
        ['Refunds (R, incl. VAT)', rand(t.refundsCents)],
        ['Net sales (R, incl. VAT)', rand(t.netSalesCents)],
        ['VAT (R)', rand(t.vatCents)],
        ['Net sales (R, excl. VAT)', rand(t.netExVatCents)],
        ['Discounts given (R)', rand(t.discountsCents)],
        ['Cash rounding on sales (R)', rand(t.cashRoundingCents)],
        ...(costs
          ? ([
              ['Cost of goods sold (R, excl. VAT)', maybeRand(t.cogsCents)],
              ['Gross profit (R)', maybeRand(t.grossProfitCents)],
            ] as Array<[string, NumberCell | string]>)
          : []),
      ]);
    case 'series':
      return toCsvMixed([
        [
          report.period.group === 'day'
            ? 'Day'
            : report.period.group === 'week'
              ? 'Week starting'
              : 'Month starting',
          'Sales',
          'Net sales (R, incl. VAT)',
          'Net sales (R, excl. VAT)',
          ...profitHead,
        ],
        ...report.series.map((p) => [
          p.start,
          p.salesCount,
          rand(p.netSalesCents),
          rand(p.netExVatCents),
          ...profit(p.grossProfitCents),
        ]),
      ]);
    case 'products':
      return toCsvMixed([
        [
          'Product',
          'SKU',
          'Category',
          'Units',
          'Net sales (R, incl. VAT)',
          'Net sales (R, excl. VAT)',
          ...profitHead,
        ],
        ...[
          ...report.bestProducts,
          ...report.slowProducts.filter(
            (s) => !report.bestProducts.some((b) => b.variantId === s.variantId),
          ),
        ].map((p) => [
          p.description,
          p.sku,
          p.category,
          p.units,
          rand(p.netSalesCents),
          rand(p.netExVatCents),
          ...profit(p.grossProfitCents),
        ]),
      ]);
    case 'categories':
      return toCsvMixed([
        [
          'Category',
          'Units',
          'Net sales (R, incl. VAT)',
          'Net sales (R, excl. VAT)',
          ...profitHead,
        ],
        ...report.byCategory.map((c) => [
          c.name,
          c.units,
          rand(c.netSalesCents),
          rand(c.netExVatCents),
          ...profit(c.grossProfitCents),
        ]),
      ]);
    case 'employees':
      return toCsvMixed([
        ['Employee', 'Sales', 'Net sales (R, incl. VAT)'],
        ...report.byEmployee.map((e) => [e.name, e.salesCount, rand(e.netSalesCents)]),
      ]);
    case 'branches':
      return toCsvMixed([
        ['Branch', 'Sales', 'Net sales (R, incl. VAT)', 'Net sales (R, excl. VAT)', ...profitHead],
        ...report.byBranch.map((b) => [
          b.name,
          b.salesCount,
          rand(b.netSalesCents),
          rand(b.netExVatCents),
          ...profit(b.grossProfitCents),
        ]),
      ]);
    case 'payments':
      return toCsvMixed([
        ['Method', 'Received (R)', 'Refunded (R)', 'Net (R)'],
        ...report.byPayment.map((p) => [
          p.method,
          rand(p.receivedCents),
          rand(p.refundedCents),
          rand(p.netCents),
        ]),
      ]);
  }
}
