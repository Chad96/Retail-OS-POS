import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { throwIfError } from '../../core/db/db-errors.js';
import { ForbiddenError } from '../../core/errors/app-error.js';
import {
  newImagePath,
  processProductImage,
  removeProductImage,
  signProductImages,
  uploadProductImage,
} from '../../core/storage/product-images.js';
import { loadProduct } from '../products/products.repository.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

/** Points the product at a new picture (or none) and returns the path it replaced. */
async function rpcSetImage(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  productId: string,
  path: string | null,
): Promise<string | null> {
  const { data, error } = await service.rpc('set_product_image', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_product_id: productId,
    p_path: path,
  });
  throwIfError(error);
  return (data as string | null) ?? null;
}

/**
 * Checks and shrinks the upload, stores it, and only then points the product at
 * it. If pointing fails (no permission, product gone) the stored file is removed
 * again, and the old picture is deleted only once the new one is in place.
 */
export async function setProductImage(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  productId: string,
  upload: Buffer,
): Promise<{ imageUrl: string | null }> {
  if (!business.permissions.has('products.manage')) {
    throw new ForbiddenError('You do not have permission to change product pictures');
  }
  // Fail fast for a product that is not in this business, before any work.
  await loadProduct(db.userDb, business.businessId, productId);

  const processed = await processProductImage(upload);
  const path = newImagePath(business.businessId, productId);
  await uploadProductImage(db.service, path, processed.data);

  let previous: string | null;
  try {
    previous = await rpcSetImage(db.service, actorUserId, business.businessId, productId, path);
  } catch (error) {
    await removeProductImage(db.service, path);
    throw error;
  }
  if (previous) await removeProductImage(db.service, previous);

  const urls = await signProductImages(db.service, [path]);
  return { imageUrl: urls.get(path) ?? null };
}

export async function removeProductPicture(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  productId: string,
): Promise<void> {
  const previous = await rpcSetImage(db.service, actorUserId, business.businessId, productId, null);
  if (previous) await removeProductImage(db.service, previous);
}
