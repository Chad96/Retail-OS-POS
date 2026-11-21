import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { addRateBody, createTaxCategoryBody, taxCategoryParams } from './tax-categories.schema.js';
import { addTaxRate, createTaxCategory, listTaxCategories } from './tax-categories.service.js';

export async function taxCategoriesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  app.get('/tax-categories', { preHandler: guards.authorize('products.view') }, async (request) => {
    const user = requireUser(request);
    return listTaxCategories(
      ctx.db.forUser(user.accessToken),
      ctx.db.service,
      requireBusiness(request),
    );
  });

  // VAT configuration is a business-level decision, so it needs business.manage.
  app.post(
    '/tax-categories',
    { preHandler: guards.authorize('business.manage') },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = createTaxCategoryBody.parse(request.body);
      const result = await createTaxCategory(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        body,
      );
      return reply.status(201).send(result);
    },
  );

  app.post(
    '/tax-categories/:taxCategoryId/rates',
    { preHandler: guards.authorize('business.manage') },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { taxCategoryId } = taxCategoryParams.parse(request.params);
      const body = addRateBody.parse(request.body);
      await addTaxRate(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        taxCategoryId,
        body,
      );
      return reply.status(204).send();
    },
  );
}
