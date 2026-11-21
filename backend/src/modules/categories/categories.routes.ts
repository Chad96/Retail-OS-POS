import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  categoryParams,
  createCategoryBody,
  listCategoriesQuery,
  updateCategoryBody,
} from './categories.schema.js';
import { createCategory, listCategories, updateCategory } from './categories.service.js';

export async function categoriesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  app.get('/categories', { preHandler: guards.authorize('products.view') }, async (request) => {
    const { includeArchived } = listCategoriesQuery.parse(request.query);
    const user = requireUser(request);
    return listCategories(
      ctx.db.forUser(user.accessToken),
      requireBusiness(request),
      includeArchived === 'true',
    );
  });

  app.post(
    '/categories',
    { preHandler: guards.authorize('products.manage') },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { name } = createCategoryBody.parse(request.body);
      const category = await createCategory(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        name,
      );
      return reply.status(201).send(category);
    },
  );

  app.patch(
    '/categories/:categoryId',
    { preHandler: guards.authorize('products.manage') },
    async (request) => {
      const { categoryId } = categoryParams.parse(request.params);
      const patch = updateCategoryBody.parse(request.body);
      return updateCategory(
        ctx.db.service,
        requireUser(request).id,
        requireBusiness(request),
        categoryId,
        patch,
      );
    },
  );
}
