import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  createSupplierBody,
  listSuppliersQuery,
  supplierParams,
  updateSupplierBody,
} from './suppliers.schema.js';
import {
  createSupplier,
  getSupplier,
  listSuppliers,
  updateSupplier,
  type Db,
} from './suppliers.service.js';

export async function suppliersRoutes(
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

  app.get('/suppliers', view, async (request) => {
    const query = listSuppliersQuery.parse(request.query);
    return listSuppliers(db(request), requireBusiness(request), query);
  });

  app.get('/suppliers/:supplierId', view, async (request) => {
    const { supplierId } = supplierParams.parse(request.params);
    return getSupplier(db(request), requireBusiness(request), supplierId);
  });

  app.post('/suppliers', manage, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createSupplierBody.parse(request.body);
    const supplier = await createSupplier(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(supplier);
  });

  app.patch(
    '/suppliers/:supplierId',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { supplierId } = supplierParams.parse(request.params);
      const body = updateSupplierBody.parse(request.body);
      await updateSupplier(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        supplierId,
        body,
      );
      return reply.status(204).send();
    },
  );
}
