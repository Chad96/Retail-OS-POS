import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { ValidationError } from '../../core/errors/app-error.js';
import { MAX_IMPORT_BYTES } from './product-csv.parse.js';
import { exportProducts, importProducts, type Db } from './product-csv.service.js';

const exportQuery = z
  .object({
    status: z.enum(['active', 'archived', 'all']).default('active'),
    categoryId: z.uuid().optional(),
  })
  .strict();

/** Query strings carry booleans as text. */
const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

const importQuery = z
  .object({
    dryRun: flag.default(false),
    updateExisting: flag.default(true),
  })
  .strict();

export async function productCsvRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  // The file arrives as the request body itself (Content-Type: text/csv), which
  // keeps the upload simple and capped at a size we can check before parsing.
  app.addContentTypeParser(
    'text/csv',
    { parseAs: 'string', bodyLimit: MAX_IMPORT_BYTES },
    (_request, body, done) => done(null, body),
  );

  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });

  app.get(
    '/products/export',
    { preHandler: guards.authorize('products.view') },
    async (request, reply) => {
      const query = exportQuery.parse(request.query);
      const csv = await exportProducts(db(request), requireBusiness(request), query);
      const date = new Date().toISOString().slice(0, 10);
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="products-${date}.csv"`)
        .header('cache-control', 'no-store')
        .send(csv);
    },
  );

  app.post(
    '/products/import',
    { preHandler: guards.authorize('products.manage'), bodyLimit: MAX_IMPORT_BYTES },
    async (request) => {
      const options = importQuery.parse(request.query);
      if (typeof request.body !== 'string') {
        throw new ValidationError('Send the file as text/csv');
      }
      return importProducts(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        request.body,
        options,
      );
    },
  );
}
