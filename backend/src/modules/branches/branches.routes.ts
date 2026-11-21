import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { branchParams, createBranchBody, updateBranchBody } from './branches.schema.js';
import { createBranch, getBranches, updateBranch } from './branches.service.js';

export async function branchesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  app.get('/branches', { preHandler: guards.authorize('branches.view') }, async (request) => {
    const user = requireUser(request);
    return getBranches(ctx.db.forUser(user.accessToken), requireBusiness(request));
  });

  app.post(
    '/branches',
    { preHandler: guards.authorize('branches.manage') },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const user = requireUser(request);
      const body = createBranchBody.parse(request.body);
      const branch = await createBranch(ctx.db.service, user.id, requireBusiness(request), body);
      return reply.status(201).send(branch);
    },
  );

  app.patch(
    '/branches/:branchId',
    { preHandler: guards.authorize('branches.manage') },
    async (request) => {
      const user = requireUser(request);
      const { branchId } = branchParams.parse(request.params);
      const body = updateBranchBody.parse(request.body);
      return updateBranch(ctx.db.service, user.id, requireBusiness(request), branchId, body);
    },
  );
}
