import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  periodReportQuery,
  stockReportExportQuery,
  stockReportQuery,
} from './operations.schema.js';
import {
  registerReconciliation,
  registerReconciliationCsv,
  stockReport,
  stockReportCsv,
  vatReport,
  vatReportCsv,
} from './operations.service.js';

/** Today as YYYY-MM-DD (UTC) for a file name; the stock report is a snapshot of now. */
const todayStamp = (): string => new Date().toISOString().slice(0, 10);
import { salesReportExportQuery, salesReportQuery } from './reports.schema.js';
import { salesReport, salesReportCsv } from './reports.service.js';

export async function reportsRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  const view = { preHandler: guards.authorize('reports.view') };
  const service = () => ctx.db.service;

  app.get('/reports/sales', view, async (request: FastifyRequest) => {
    const query = salesReportQuery.parse(request.query);
    return salesReport(service(), requireUser(request).id, requireBusiness(request), query);
  });

  const csvReply = (reply: FastifyReply, filename: string, csv: string) =>
    reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('cache-control', 'no-store')
      .send(csv);

  app.get('/reports/stock', view, async (request: FastifyRequest) => {
    const query = stockReportQuery.parse(request.query);
    return stockReport(service(), requireUser(request).id, requireBusiness(request), query);
  });

  app.get('/reports/stock/export', view, async (request, reply) => {
    const query = stockReportExportQuery.parse(request.query);
    const csv = await stockReportCsv(
      service(),
      requireUser(request).id,
      requireBusiness(request),
      query,
    );
    return csvReply(reply, `stock-${query.section}-${todayStamp()}.csv`, csv);
  });

  app.get('/reports/vat', view, async (request: FastifyRequest) => {
    const query = periodReportQuery.parse(request.query);
    return vatReport(service(), requireUser(request).id, requireBusiness(request), query);
  });

  app.get('/reports/vat/export', view, async (request, reply) => {
    const query = periodReportQuery.parse(request.query);
    const csv = await vatReportCsv(
      service(),
      requireUser(request).id,
      requireBusiness(request),
      query,
    );
    return csvReply(reply, `vat-${query.from}-to-${query.to}.csv`, csv);
  });

  app.get('/reports/registers', view, async (request: FastifyRequest) => {
    const query = periodReportQuery.parse(request.query);
    return registerReconciliation(
      service(),
      requireUser(request).id,
      requireBusiness(request),
      query,
    );
  });

  app.get('/reports/registers/export', view, async (request, reply) => {
    const query = periodReportQuery.parse(request.query);
    const csv = await registerReconciliationCsv(
      service(),
      requireUser(request).id,
      requireBusiness(request),
      query,
    );
    return csvReply(reply, `registers-${query.from}-to-${query.to}.csv`, csv);
  });

  app.get('/reports/sales/export', view, async (request, reply) => {
    const query = salesReportExportQuery.parse(request.query);
    const csv = await salesReportCsv(
      service(),
      requireUser(request).id,
      requireBusiness(request),
      query,
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="sales-${query.section}-${query.from}-to-${query.to}.csv"`,
      )
      .header('cache-control', 'no-store')
      .send(csv);
  });
}
