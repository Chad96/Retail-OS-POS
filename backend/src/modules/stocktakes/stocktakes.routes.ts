import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  listStocktakesQuery,
  recordCountBody,
  startStocktakeBody,
  stocktakeLinesQuery,
  stocktakeParams,
} from './stocktakes.schema.js';
import {
  cancelStocktake,
  completeStocktake,
  getStocktake,
  listLines,
  listStocktakes,
  recordCount,
  startStocktake,
  type Db,
} from './stocktakes.service.js';

export async function stocktakesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('inventory.view') };
  const adjust = { preHandler: guards.authorize('inventory.adjust') };

  app.get('/stocktakes', view, async (request) => {
    const query = listStocktakesQuery.parse(request.query);
    return listStocktakes(db(request), requireBusiness(request), query);
  });

  app.get('/stocktakes/:stocktakeId', view, async (request) => {
    const { stocktakeId } = stocktakeParams.parse(request.params);
    return getStocktake(db(request), requireBusiness(request), stocktakeId);
  });

  app.get('/stocktakes/:stocktakeId/lines', view, async (request) => {
    const { stocktakeId } = stocktakeParams.parse(request.params);
    const query = stocktakeLinesQuery.parse(request.query);
    return listLines(db(request), requireBusiness(request), stocktakeId, query);
  });

  app.post('/stocktakes', adjust, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = startStocktakeBody.parse(request.body);
    const id = await startStocktake(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send({ id });
  });

  app.put(
    '/stocktakes/:stocktakeId/counts',
    adjust,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { stocktakeId } = stocktakeParams.parse(request.params);
      const body = recordCountBody.parse(request.body);
      const result = await recordCount(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        stocktakeId,
        body,
      );
      return reply.status(200).send(result);
    },
  );

  app.post(
    '/stocktakes/:stocktakeId/complete',
    adjust,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { stocktakeId } = stocktakeParams.parse(request.params);
      const result = await completeStocktake(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        stocktakeId,
      );
      return reply.status(200).send(result);
    },
  );

  app.post(
    '/stocktakes/:stocktakeId/cancel',
    adjust,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { stocktakeId } = stocktakeParams.parse(request.params);
      await cancelStocktake(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        stocktakeId,
      );
      return reply.status(204).send();
    },
  );
}
