import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { createSaleBody, listSalesQuery, saleParams } from './sales.schema.js';
import { createSale, getSale, listSales, type Db } from './sales.service.js';

export async function salesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const create = { preHandler: guards.authorize('sales.create') };
  const view = { preHandler: guards.authorize('sales.view') };

  app.get('/sales', view, async (request) => {
    const query = listSalesQuery.parse(request.query);
    return listSales(db(request), requireBusiness(request), query);
  });

  app.get('/sales/:saleId', view, async (request) => {
    const { saleId } = saleParams.parse(request.params);
    return getSale(db(request), requireBusiness(request), saleId);
  });

  // 201 for a new sale; 200 when the same sale had already been recorded.
  app.post('/sales', create, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createSaleBody.parse(request.body);
    const result = await createSale(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(result.replayed ? 200 : 201).send(result);
  });
}
