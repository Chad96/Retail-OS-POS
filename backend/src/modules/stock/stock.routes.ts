import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  adjustmentBody,
  branchQuery,
  movementParams,
  movementsQuery,
  reorderLevelBody,
  reverseBody,
  stockListQuery,
} from './stock.schema.js';
import {
  getSummary,
  listMovements,
  listStock,
  recordAdjustment,
  reverseMovement,
  setReorderLevel,
  type Db,
} from './stock.service.js';

export async function stockRoutes(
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

  app.get('/stock', view, async (request) => {
    const query = stockListQuery.parse(request.query);
    return listStock(db(request), requireBusiness(request), query);
  });

  app.get('/stock/summary', view, async (request) => {
    const { branchId } = branchQuery.parse(request.query);
    return getSummary(db(request), requireBusiness(request), branchId);
  });

  app.get('/stock/movements', view, async (request) => {
    const query = movementsQuery.parse(request.query);
    return listMovements(db(request), requireBusiness(request), query);
  });

  app.post('/stock/adjustments', adjust, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = adjustmentBody.parse(request.body);
    const result = await recordAdjustment(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(result);
  });

  app.post(
    '/stock/movements/:movementId/reverse',
    adjust,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { movementId } = movementParams.parse(request.params);
      const body = reverseBody.parse(request.body ?? {});
      const result = await reverseMovement(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        movementId,
        body.note,
      );
      return reply.status(201).send(result);
    },
  );

  app.put('/stock/reorder-level', adjust, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = reorderLevelBody.parse(request.body);
    await setReorderLevel(db(request), requireUser(request).id, requireBusiness(request), body);
    return reply.status(204).send();
  });
}
