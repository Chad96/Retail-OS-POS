import type { FastifyInstance } from 'fastify';
import type { AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { createBusinessesController } from './businesses.controller.js';

export async function businessesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  const controller = createBusinessesController(ctx);

  // Open sign-up lets anyone create a business, so this is rate limited.
  app.post(
    '/businesses',
    {
      preHandler: guards.authenticate,
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    },
    controller.create,
  );

  app.get('/business', { preHandler: guards.authorize('business.view') }, controller.get);
  app.patch('/business', { preHandler: guards.authorize('business.manage') }, controller.update);
}
