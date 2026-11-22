import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import { ValidationError } from '../../core/errors/app-error.js';
import { ACCEPTED_TYPES, MAX_UPLOAD_BYTES } from '../../core/storage/product-images.js';
import { productParams } from '../products/products.schema.js';
import { removeProductPicture, setProductImage, type Db } from './product-images.service.js';

export async function productImagesRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  // The picture is the request body itself (Content-Type: image/jpeg, image/png
  // or image/webp), capped before it is read. Anything else is refused.
  app.addContentTypeParser(
    [...ACCEPTED_TYPES],
    { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES },
    (_request, body, done) => done(null, body),
  );

  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const manage = { preHandler: guards.authorize('products.manage') };

  app.put(
    '/products/:productId/image',
    { ...manage, bodyLimit: MAX_UPLOAD_BYTES },
    async (request) => {
      const { productId } = productParams.parse(request.params);
      if (!Buffer.isBuffer(request.body)) {
        throw new ValidationError('Send the picture as a JPEG, PNG or WebP file');
      }
      return setProductImage(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        productId,
        request.body,
      );
    },
  );

  app.delete('/products/:productId/image', manage, async (request, reply) => {
    const { productId } = productParams.parse(request.params);
    await removeProductPicture(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      productId,
    );
    return reply.status(204).send();
  });
}
