import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  confirmReceiptBody,
  createReceiptBody,
  historyQuery,
  listReceiptsQuery,
  orderReceiptsParams,
  receiptParams,
  updateReceiptBody,
  variantParams,
} from './goods-receipts.schema.js';
import {
  confirmReceipt,
  createReceipt,
  discardReceipt,
  getCostHistory,
  getPurchaseHistory,
  getReceipt,
  listReceipts,
  listReceiptsForOrder,
  updateReceipt,
  type Db,
} from './goods-receipts.service.js';

export async function goodsReceiptsRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('purchases.view') };
  const receive = { preHandler: guards.authorize('purchases.receive') };
  const viewCosts = { preHandler: guards.authorize('products.view_costs') };
  const actor = (request: FastifyRequest) => requireUser(request).id;

  app.get('/receipts', view, async (request) => {
    const query = listReceiptsQuery.parse(request.query);
    return listReceipts(db(request), requireBusiness(request), query);
  });

  app.get('/purchase-orders/:purchaseOrderId/receipts', view, async (request) => {
    const { purchaseOrderId } = orderReceiptsParams.parse(request.params);
    return listReceiptsForOrder(db(request), requireBusiness(request), purchaseOrderId);
  });

  // A draft count: nothing moves in stock until it is confirmed.
  app.post(
    '/purchase-orders/:purchaseOrderId/receipts',
    receive,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { purchaseOrderId } = orderReceiptsParams.parse(request.params);
      const body = createReceiptBody.parse(request.body);
      const note = await createReceipt(
        db(request),
        actor(request),
        requireBusiness(request),
        purchaseOrderId,
        body,
      );
      return reply.status(201).send(note);
    },
  );

  app.get('/receipts/:receiptId', view, async (request) => {
    const { receiptId } = receiptParams.parse(request.params);
    return getReceipt(db(request), requireBusiness(request), receiptId);
  });

  app.put('/receipts/:receiptId', receive, async (request) => {
    const { receiptId } = receiptParams.parse(request.params);
    const body = updateReceiptBody.parse(request.body);
    return updateReceipt(db(request), actor(request), requireBusiness(request), receiptId, body);
  });

  app.post('/receipts/:receiptId/confirm', receive, async (request) => {
    const { receiptId } = receiptParams.parse(request.params);
    const { version } = confirmReceiptBody.parse(request.body);
    return confirmReceipt(
      db(request),
      actor(request),
      requireBusiness(request),
      receiptId,
      version,
    );
  });

  app.post('/receipts/:receiptId/discard', receive, async (request) => {
    const { receiptId } = receiptParams.parse(request.params);
    return discardReceipt(db(request), actor(request), requireBusiness(request), receiptId);
  });

  // Costs are sensitive: the cost history needs the same permission as cost prices.
  app.get('/variants/:variantId/cost-history', viewCosts, async (request) => {
    const { variantId } = variantParams.parse(request.params);
    const query = historyQuery.parse(request.query);
    return getCostHistory(db(request), requireBusiness(request), variantId, query);
  });

  app.get('/variants/:variantId/purchases', view, async (request) => {
    const { variantId } = variantParams.parse(request.params);
    const query = historyQuery.parse(request.query);
    return getPurchaseHistory(db(request), requireBusiness(request), variantId, query);
  });
}
