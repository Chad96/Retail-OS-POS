import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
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
