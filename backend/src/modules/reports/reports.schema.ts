import { z } from 'zod';

/**
 * Sales reports. Every figure is worked out by the database from the immutable sale,
 * refund and cost rows; the browser only ever shows what comes back.
 */

/** A calendar day, `YYYY-MM-DD`, in the business's own time zone. */
const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

export const salesReportQuery = z
  .object({
    from: calendarDay,
    to: calendarDay,
    /** Leave out for every branch the caller may use. */
    branchId: z.uuid().optional(),
    group: z.enum(['day', 'week', 'month']).default('day'),
  })
  .strict()
  .refine((q) => q.from <= q.to, {
    message: 'The start date is after the end date',
    path: ['from'],
  });

export const salesReportExportQuery = salesReportQuery.safeExtend({
  section: z.enum([
    'summary',
    'series',
    'products',
    'categories',
    'employees',
    'branches',
    'payments',
  ]),
});

export type SalesReportQuery = z.infer<typeof salesReportQuery>;
export type SalesReportExportQuery = z.infer<typeof salesReportExportQuery>;

/** Money is whole cents. Cost and profit fields are null for people without reports.view_costs. */
export interface ReportTotalsDto {
  salesCount: number;
  refundCount: number;
  grossSalesCents: number;
  refundsCents: number;
  netSalesCents: number;
  vatCents: number;
  netExVatCents: number;
  unitsSold: number;
  discountsCents: number;
  cashRoundingCents: number;
  averageSaleCents: number;
  cogsCents: number | null;
  grossProfitCents: number | null;
  marginBps: number | null;
  /** Sale lines with no recorded cost, which count as costing nothing. */
  zeroCostLines: number | null;
}

export interface ReportPointDto {
  start: string;
  salesCount: number;
  netSalesCents: number;
  netExVatCents: number;
  grossProfitCents: number | null;
}

export interface ReportPaymentDto {
  method: 'cash' | 'card';
  receivedCents: number;
  refundedCents: number;
  netCents: number;
}

export interface ReportCategoryDto {
  categoryId: string | null;
  name: string;
  units: number;
  netSalesCents: number;
  netExVatCents: number;
  grossProfitCents: number | null;
}

export interface ReportEmployeeDto {
  userId: string;
  name: string;
  salesCount: number;
  netSalesCents: number;
}

export interface ReportBranchDto {
  branchId: string;
  name: string;
  salesCount: number;
  netSalesCents: number;
  netExVatCents: number;
  grossProfitCents: number | null;
}

export interface ReportProductDto {
  variantId: string;
  description: string;
  sku: string;
  category: string;
  units: number;
  netSalesCents: number;
  netExVatCents: number;
  grossProfitCents: number | null;
}

export interface SalesReportDto {
  period: {
    from: string;
    to: string;
    group: 'day' | 'week' | 'month';
    timezone: string;
    branchId: string | null;
  };
  canSeeCosts: boolean;
  totals: ReportTotalsDto;
  series: ReportPointDto[];
  byPayment: ReportPaymentDto[];
  byCategory: ReportCategoryDto[];
  byEmployee: ReportEmployeeDto[];
  byBranch: ReportBranchDto[];
  bestProducts: ReportProductDto[];
  slowProducts: ReportProductDto[];
}
