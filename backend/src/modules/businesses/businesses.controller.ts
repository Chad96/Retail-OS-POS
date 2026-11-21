import type { FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { createBusinessBody, updateBusinessBody } from './businesses.schema.js';
import { createBusiness, getBusiness, patchBusiness } from './businesses.service.js';

export function createBusinessesController(ctx: AppContext) {
  return {
    async create(request: FastifyRequest, reply: FastifyReply) {
      const user = requireUser(request);
      const body = createBusinessBody.parse(request.body);
      const result = await createBusiness(ctx.db.service, user.id, body);
      return reply.status(201).send(result);
    },

    async get(request: FastifyRequest) {
      const user = requireUser(request);
      return getBusiness(ctx.db.forUser(user.accessToken), requireBusiness(request));
    },

    async update(request: FastifyRequest) {
      const user = requireUser(request);
      const body = updateBusinessBody.parse(request.body);
      return patchBusiness(ctx.db.service, user.id, requireBusiness(request), body);
    },
  };
}
