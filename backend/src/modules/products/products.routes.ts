import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  addBarcodeBody,
  addVariantBody,
  barcodeParams,
  createProductBody,
  listProductsQuery,
  lookupQuery,
  productParams,
  updateProductBody,
  updateVariantBody,
  variantParams,
} from './products.schema.js';
import {
  addBarcode,
  addVariant,
  createProduct,
  getProduct,
  listProducts,
  lookupByCode,
  removeBarcode,
  updateProduct,
  updateVariant,
  type Db,
} from './products.service.js';

export async function productsRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('products.view') };
  const manage = { preHandler: guards.authorize('products.manage') };

  app.get('/products', view, async (request) => {
    const query = listProductsQuery.parse(request.query);
    return listProducts(db(request), requireBusiness(request), query);
  });

  app.get('/products/:productId', view, async (request) => {
    const { productId } = productParams.parse(request.params);
    return getProduct(db(request), requireBusiness(request), productId);
  });

  app.post('/products', manage, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createProductBody.parse(request.body);
    const result = await createProduct(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(result);
  });

  app.patch(
    '/products/:productId',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { productId } = productParams.parse(request.params);
      const body = updateProductBody.parse(request.body);
      await updateProduct(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        productId,
        body,
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/products/:productId/variants',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { productId } = productParams.parse(request.params);
      const body = addVariantBody.parse(request.body);
      const variantId = await addVariant(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        productId,
        body,
      );
      return reply.status(201).send({ variantId });
    },
  );

  // Resolves a scanned barcode or typed SKU. Registered before /variants/:variantId.
  app.get('/variants/lookup', view, async (request) => {
    const { code } = lookupQuery.parse(request.query);
    return lookupByCode(db(request), requireBusiness(request), code);
  });

  app.patch(
    '/variants/:variantId',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { variantId } = variantParams.parse(request.params);
      const body = updateVariantBody.parse(request.body);
      await updateVariant(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        variantId,
        body,
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/variants/:variantId/barcodes',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { variantId } = variantParams.parse(request.params);
      const { code } = addBarcodeBody.parse(request.body);
      const barcode = await addBarcode(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        variantId,
        code,
      );
      return reply.status(201).send(barcode);
    },
  );

  app.delete(
    '/barcodes/:barcodeId',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { barcodeId } = barcodeParams.parse(request.params);
      await removeBarcode(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        barcodeId,
      );
      return reply.status(204).send();
    },
  );
}
