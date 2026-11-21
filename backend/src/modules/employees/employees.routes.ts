import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  acceptInvitationBody,
  inviteBody,
  invitationParams,
  memberParams,
  updateMemberBody,
} from './employees.schema.js';
import {
  acceptInvitation,
  cancelInvitation,
  getInvitations,
  getMembers,
  getRoles,
  inviteEmployee,
  updateMember,
} from './employees.service.js';

export async function employeesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  const userDb = (request: FastifyRequest) => ctx.db.forUser(requireUser(request).accessToken);

  app.get('/employees', { preHandler: guards.authorize('employees.view') }, async (request) =>
    getMembers(userDb(request), requireBusiness(request)),
  );

  app.patch(
    '/employees/:membershipId',
    { preHandler: guards.authorize('employees.manage') },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { membershipId } = memberParams.parse(request.params);
      const body = updateMemberBody.parse(request.body);
      await updateMember(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        membershipId,
        body,
      );
      return reply.status(204).send();
    },
  );

  app.get('/roles', { preHandler: guards.authorize('roles.view') }, async (request) =>
    getRoles(userDb(request), requireBusiness(request)),
  );

  app.get('/invitations', { preHandler: guards.authorize('employees.manage') }, async (request) =>
    getInvitations(userDb(request), requireBusiness(request)),
  );

  app.post(
    '/invitations',
    {
      preHandler: guards.authorize('employees.manage'),
      config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = inviteBody.parse(request.body);
      const result = await inviteEmployee(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        body,
      );
      return reply.status(201).send(result);
    },
  );

  app.delete(
    '/invitations/:invitationId',
    { preHandler: guards.authorize('employees.manage') },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { invitationId } = invitationParams.parse(request.params);
      await cancelInvitation(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        invitationId,
      );
      return reply.status(204).send();
    },
  );

  // Any signed-in user may redeem a valid invitation addressed to their email.
  // Tight limit: the token is the only secret, so slow down guessing.
  app.post(
    '/invitations/accept',
    {
      preHandler: guards.authenticate,
      config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
    },
    async (request) => {
      const { token } = acceptInvitationBody.parse(request.body);
      return acceptInvitation(ctx.db.service, requireUser(request).id, token);
    },
  );
}
