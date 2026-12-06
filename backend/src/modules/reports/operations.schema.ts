import { z } from 'zod';

/**
 * Stock valuation, the VAT report and register reconciliation. As with sales reports, every
 * figure is worked out by the database; the browser only shows what comes back.
 */

const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

export const stockReportQuery = z
  .object({
    /** Leave out for every branch the caller may use. */
    branchId: z.uuid().optional(),
  })
  .strict();

export const stockReportExportQuery = stockReportQuery.safeExtend({
  section: z.enum(['summary', 'branches', 'categories', 'products']),
});

export const periodReportQuery = z
  .object({
    from: calendarDay,
    to: calendarDay,
    branchId: z.uuid().optional(),
  })
  .strict()
  .refine((q) => q.from <= q.to, {
    message: 'The start date is after the end date',
    path: ['from'],
  });

export type StockReportQuery = z.infer<typeof stockReportQuery>;
export type StockReportExportQuery = z.infer<typeof stockReportExportQuery>;
export type PeriodReportQuery = z.infer<typeof periodReportQuery>;

/** Cost values are null for people without reports.view_costs. */
export interface StockValueDto {
  units: number;
  costValueCents: number | null;
  retailValueCents: number;
}

export interface StockReportDto {
  asOf: string;
  canSeeCosts: boolean;
  totals: StockValueDto & {
    linesInStock: number;
    negativeLines: number;
    negativeUnits: number;
    /** In-stock lines with no cost price (they are valued at nothing). */
    noCostLines: number | null;
  };
  byBranch: Array<StockValueDto & { branchId: string; name: string }>;
  byCategory: Array<StockValueDto & { categoryId: string | null; name: string }>;
  topLines: Array<
    StockValueDto & {
      variantId: string;
      description: string;
      sku: string;
      category: string;
      noCost: boolean | null;
    }
  >;
}

export interface VatAmountsDto {
  salesInclCents: number;
  salesVatCents: number;
  refundsInclCents: number;
  refundsVatCents: number;
  netInclCents: number;
  netVatCents: number;
  netExclCents: number;
}

export interface VatReportDto {
  period: { from: string; to: string; timezone: string; branchId: string | null };
  totals: VatAmountsDto;
  byRate: Array<
    VatAmountsDto & {
      category: string;
      treatment: 'standard' | 'zero_rated' | 'exempt';
      rateBps: number;
    }
  >;
}

export interface ReconciliationShiftDto {
  shiftId: string;
  registerId: string;
  registerName: string;
  branchId: string;
  branchName: string;
  openedBy: string;
  openedAt: string;
  closedBy: string;
  closedAt: string | null;
  status: 'open' | 'closed';
  openingFloatCents: number;
  cashSalesCents: number;
  cardSalesCents: number;
  cashRefundsCents: number;
  cardRefundsCents: number;
  cashInCents: number;
  cashOutCents: number;
  expectedCents: number;
  countedCents: number | null;
  varianceCents: number | null;
  varianceReason: string | null;
  reviewRequired: boolean;
  reviewed: boolean;
  reviewedBy: string;
}

export interface ReconciliationDto {
  period: { from: string; to: string; timezone: string; branchId: string | null };
  totals: {
    shifts: number;
    openShifts: number;
    closedShifts: number;
    balancedShifts: number;
    overCents: number;
    shortCents: number;
    netVarianceCents: number;
    flaggedShifts: number;
    awaitingReview: number;
  };
  shifts: ReconciliationShiftDto[];
  /** True when more shifts matched than are listed (the list holds the latest 500). */
  truncated: boolean;
}
