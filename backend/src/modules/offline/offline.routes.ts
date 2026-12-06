import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  offlineReviewParams,
  offlineReviewQuery,
  offlineSaleBody,
  offlineSettingsBody,
  reviewOfflineSaleBody,
} from './offline.schema.js';
import {
  createOfflineSale,
  getOfflineSettings,
  listOfflineSales,
  reviewOfflineSale,
  setOfflineSettings,
  takeCatalogueSnapshot,
} from './offline.service.js';

export async function offlineRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  const service = () => ctx.db.service;

  // Anyone in the business may ask whether offline selling is on.
  app.get(
    '/offline/settings',
    { preHandler: guards.authorize('business.view') },
    async (request: FastifyRequest) => getOfflineSettings(service(), requireBusiness(request)),
  );

  // Switching offline selling on is a business decision.
  app.put(
    '/offline/settings',
    { preHandler: guards.authorize('business.manage') },
    async (request: FastifyRequest) => {
      const body = offlineSettingsBody.parse(request.body);
      return setOfflineSettings(service(), requireUser(request).id, requireBusiness(request), body);
    },
  );

  app.get(
    '/offline/snapshot',
    {
      preHandler: guards.authorize('sales.create'),
      config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
    },
    async (request: FastifyRequest, reply) => {
      const snapshot = await takeCatalogueSnapshot(
        service(),
        requireUser(request).id,
        requireBusiness(request),
      );
      return reply.header('cache-control', 'no-store').send(snapshot);
    },
  );

  // An offline cash sale arriving from a till that was disconnected. Priced by the server.
  app.post(
    '/offline/sales',
    { preHandler: guards.authorize('sales.create') },
    async (request: FastifyRequest, reply) => {
      const body = offlineSaleBody.parse(request.body);
      const result = await createOfflineSale(
        service(),
        requireUser(request).id,
        requireBusiness(request),
        body,
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    },
  );

  // A manager's list of offline sales the server flagged, and the record that one was looked at.
  const review = { preHandler: guards.authorize('offline.review') };

  app.get('/offline/review', review, async (request: FastifyRequest) => {
    const query = offlineReviewQuery.parse(request.query);
    return listOfflineSales(service(), requireUser(request).id, requireBusiness(request), query);
  });

  app.post('/offline/sales/:saleId/review', review, async (request: FastifyRequest) => {
    const { saleId } = offlineReviewParams.parse(request.params);
    const body = reviewOfflineSaleBody.parse(request.body ?? {});
    return reviewOfflineSale(
      service(),
      requireUser(request).id,
      requireBusiness(request),
      saleId,
      body,
    );
  });
}
