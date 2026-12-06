import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  createCustomerBody,
  customerHistoryQuery,
  customerParams,
  listCustomersQuery,
  updateCustomerBody,
} from './customers.schema.js';
import {
  anonymise,
  createCustomer,
  customerHistory,
  getCustomer,
  listCustomers,
  updateCustomer,
  type Db,
} from './customers.service.js';

export async function customersRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('customers.view') };
  const create = { preHandler: guards.authorize('customers.create') };
  const manage = { preHandler: guards.authorize('customers.manage') };

  app.get('/customers', view, async (request) => {
    const query = listCustomersQuery.parse(request.query);
    return listCustomers(db(request), requireBusiness(request), query);
  });

  app.get('/customers/:customerId', view, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    return getCustomer(db(request), requireUser(request).id, requireBusiness(request), customerId);
  });

  app.post('/customers', create, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createCustomerBody.parse(request.body);
    const customer = await createCustomer(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(customer);
  });

  app.put('/customers/:customerId', manage, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    const body = updateCustomerBody.parse(request.body);
    return updateCustomer(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      customerId,
      body,
    );
  });

  app.post('/customers/:customerId/anonymise', manage, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    return anonymise(db(request), requireUser(request).id, requireBusiness(request), customerId);
  });

  app.get('/customers/:customerId/purchases', manage, async (request) => {
    const { customerId } = customerParams.parse(request.params);
    const query = customerHistoryQuery.parse(request.query);
    return customerHistory(db(request), requireBusiness(request), customerId, query);
  });
}
