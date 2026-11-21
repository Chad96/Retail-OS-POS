import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  createTransferBody,
  listTransfersQuery,
  receiveBody,
  transferParams,
} from './transfers.schema.js';
import {
  cancelTransfer,
  createTransfer,
  getTransfer,
  listTransfers,
  receiveTransfer,
  type Db,
} from './transfers.service.js';

export async function transfersRoutes(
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

  app.get('/transfers', view, async (request) => {
    const query = listTransfersQuery.parse(request.query);
    return listTransfers(db(request), requireBusiness(request), query);
  });

  app.get('/transfers/:transferId', view, async (request) => {
    const { transferId } = transferParams.parse(request.params);
    return getTransfer(db(request), requireBusiness(request), transferId);
  });

  app.post('/transfers', adjust, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createTransferBody.parse(request.body);
    const id = await createTransfer(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send({ id });
  });

  app.post(
    '/transfers/:transferId/receive',
    adjust,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { transferId } = transferParams.parse(request.params);
      const body = receiveBody.parse(request.body ?? {});
      const result = await receiveTransfer(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        transferId,
        body,
      );
      return reply.status(200).send(result);
    },
  );

  app.post(
    '/transfers/:transferId/cancel',
    adjust,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { transferId } = transferParams.parse(request.params);
      await cancelTransfer(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        transferId,
      );
      return reply.status(204).send();
    },
  );
}
