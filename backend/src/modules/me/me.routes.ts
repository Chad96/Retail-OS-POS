import type { FastifyInstance } from 'fastify';
import { requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { getMe } from './me.service.js';

export async function meRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  app.get('/me', { preHandler: guards.authenticate }, async (request) => {
    const user = requireUser(request);
    return getMe(ctx.db.service, user.id);
  });
}
