import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { listParkedQuery, parkedParams, parkSaleBody } from './parked-sales.schema.js';
import {
  discardParked,
  listParked,
  parkSale,
  resumeParked,
  type Db,
} from './parked-sales.service.js';

export async function parkedSalesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  // Parking is part of ringing up sales: whoever may sell may park.
  const sell = { preHandler: guards.authorize('sales.create') };

  app.get('/parked-sales', sell, async (request) => {
    const { branchId } = listParkedQuery.parse(request.query);
    return listParked(db(request), requireBusiness(request), branchId);
  });

  app.post('/parked-sales', sell, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = parkSaleBody.parse(request.body);
    const parked = await parkSale(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(parked);
  });

  // Takes the sale out of the list and returns it priced as of now.
  app.post('/parked-sales/:parkedId/resume', sell, async (request) => {
    const { parkedId } = parkedParams.parse(request.params);
    return resumeParked(db(request), requireUser(request).id, requireBusiness(request), parkedId);
  });

  app.delete(
    '/parked-sales/:parkedId',
    sell,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { parkedId } = parkedParams.parse(request.params);
      await discardParked(db(request), requireUser(request).id, requireBusiness(request), parkedId);
      return reply.status(204).send();
    },
  );
}
