import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { customerParams } from '../customers/customers.schema.js';
import {
  adjustBody,
  createRewardBody,
  enrolBody,
  ledgerQuery,
  rewardParams,
  updateLoyaltySettingsBody,
  updateRewardBody,
} from './loyalty.schema.js';
import {
  adjust,
  createReward,
  enrol,
  getLoyalty,
  ledger,
  leave,
  updateReward,
  updateSettings,
  type Db,
} from './loyalty.service.js';

export async function loyaltyRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('loyalty.view') };
  const manage = { preHandler: guards.authorize('loyalty.manage') };
  const enrolGuard = { preHandler: guards.authorize('customers.create') };
  const customerManage = { preHandler: guards.authorize('customers.manage') };

  app.get('/loyalty', view, async (request) => getLoyalty(db(request), requireBusiness(request)));

  app.put('/loyalty/settings', manage, async (request) => {
    const body = updateLoyaltySettingsBody.parse(request.body);
    return updateSettings(db(request), requireUser(request).id, requireBusiness(request), body);
  });

  app.post('/loyalty/rewards', manage, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createRewardBody.parse(request.body);
    const reward = await createReward(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(reward);
  });

  app.patch('/loyalty/rewards/:rewardId', manage, async (request) => {
    const { rewardId } = rewardParams.parse(request.params);
    const body = updateRewardBody.parse(request.body);
    return updateReward(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      rewardId,
      body,
    );
  });

  // Joining records the customer's consent: the body must say it was given.
  app.post('/customers/:customerId/loyalty/enrol', enrolGuard, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    enrolBody.parse(request.body);
    return enrol(db(request), requireUser(request).id, requireBusiness(request), customerId);
  });

  app.post('/customers/:customerId/loyalty/leave', customerManage, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    return leave(db(request), requireUser(request).id, requireBusiness(request), customerId);
  });

  app.post('/customers/:customerId/loyalty/adjust', manage, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    const body = adjustBody.parse(request.body);
    return adjust(db(request), requireUser(request).id, requireBusiness(request), customerId, body);
  });

  app.get('/customers/:customerId/loyalty', manage, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    const query = ledgerQuery.parse(request.query);
    return ledger(db(request), requireBusiness(request), customerId, query);
  });
}
