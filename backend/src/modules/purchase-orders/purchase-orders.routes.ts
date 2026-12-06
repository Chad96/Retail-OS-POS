import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  cancelPurchaseOrderBody,
  closePurchaseOrderBody,
  createPurchaseOrderBody,
  declinePurchaseOrderBody,
  listPurchaseOrdersQuery,
  purchaseOrderParams,
  purchasingSettingsBody,
  submitPurchaseOrderBody,
  updatePurchaseOrderBody,
} from './purchase-orders.schema.js';
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  closePurchaseOrder,
  createPurchaseOrder,
  declinePurchaseOrder,
  getPurchaseOrder,
  getPurchasingSettings,
  listPurchaseOrders,
  submitPurchaseOrder,
  updatePurchaseOrder,
  updatePurchasingSettings,
  type Db,
} from './purchase-orders.service.js';

export async function purchaseOrdersRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('purchases.view') };
  const manage = { preHandler: guards.authorize('purchases.manage') };
  const approve = { preHandler: guards.authorize('purchases.approve') };
  const actor = (request: FastifyRequest) => requireUser(request).id;

  app.get('/purchase-orders', view, async (request) => {
    const query = listPurchaseOrdersQuery.parse(request.query);
    return listPurchaseOrders(db(request), requireBusiness(request), query);
  });

  app.get('/purchase-orders/:purchaseOrderId', view, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    return getPurchaseOrder(db(request), requireBusiness(request), purchaseOrderId);
  });

  app.post('/purchase-orders', manage, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createPurchaseOrderBody.parse(request.body);
    const order = await createPurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(order);
  });

  app.put('/purchase-orders/:purchaseOrderId', manage, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    const body = updatePurchaseOrderBody.parse(request.body);
    return updatePurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      purchaseOrderId,
      body,
    );
  });

  app.post('/purchase-orders/:purchaseOrderId/submit', manage, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    const { version } = submitPurchaseOrderBody.parse(request.body);
    return submitPurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      purchaseOrderId,
      version,
    );
  });

  app.post('/purchase-orders/:purchaseOrderId/approve', approve, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    return approvePurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      purchaseOrderId,
    );
  });

  app.post('/purchase-orders/:purchaseOrderId/decline', approve, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    const { reason } = declinePurchaseOrderBody.parse(request.body);
    return declinePurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      purchaseOrderId,
      reason,
    );
  });

  app.post('/purchase-orders/:purchaseOrderId/cancel', manage, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    const { reason } = cancelPurchaseOrderBody.parse(request.body);
    return cancelPurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      purchaseOrderId,
      reason,
    );
  });

  app.post('/purchase-orders/:purchaseOrderId/close', manage, async (request) => {
    const { purchaseOrderId } = purchaseOrderParams.parse(request.params);
    const { reason } = closePurchaseOrderBody.parse(request.body);
    return closePurchaseOrder(
      db(request),
      actor(request),
      requireBusiness(request),
      purchaseOrderId,
      reason,
    );
  });

  app.get('/purchasing/settings', view, async (request) =>
    getPurchasingSettings(db(request), requireBusiness(request)),
  );

  app.put('/purchasing/settings', manage, async (request) => {
    const { approvalThresholdCents } = purchasingSettingsBody.parse(request.body);
    return updatePurchasingSettings(
      db(request),
      actor(request),
      requireBusiness(request),
      approvalThresholdCents,
    );
  });
}
