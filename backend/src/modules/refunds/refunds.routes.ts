import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { createRefundBody, refundParams, refundSaleParams } from './refunds.schema.js';
import { createRefund, getRefund, type Db } from './refunds.service.js';

export async function refundsRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  // Only owners and managers refund (sales.refund); anyone who may view sales may read a credit note.
  const refund = { preHandler: guards.authorize('sales.refund') };
  const view = { preHandler: guards.authorize('sales.view') };

  // 201 for a new refund; 200 when the same refund had already been recorded.
  app.post(
    '/sales/:saleId/refunds',
    refund,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { saleId } = refundSaleParams.parse(request.params);
      const body = createRefundBody.parse(request.body);
      const result = await createRefund(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        saleId,
        body,
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    },
  );

  app.get('/refunds/:refundId', view, async (request) => {
    const { refundId } = refundParams.parse(request.params);
    return getRefund(db(request), requireBusiness(request), refundId);
  });
}
