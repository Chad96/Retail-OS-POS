import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { ValidationError } from '../errors/app-error.js';

/** Private bucket: nothing is public, and only the backend can read or write it. */
export const PRODUCT_IMAGE_BUCKET = 'product-images';

/** What a person may upload, and the largest we will accept. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** The stored picture: fits inside this square, like a thumbnail that is still sharp on a till. */
const MAX_SIDE = 800;
/** Refuses decompression bombs: a small file can describe an enormous image. */
const MAX_INPUT_PIXELS = 25_000_000;
const SIGNED_URL_SECONDS = 60 * 60;

export interface ProcessedImage {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Checks that the bytes really are a JPEG, PNG or WebP picture (the declared
 * type is not trusted), then re-encodes it: turned the right way up, shrunk to
 * fit, and with all metadata (such as GPS position) removed.
 */
export async function processProductImage(input: Buffer): Promise<ProcessedImage> {
  if (input.length === 0) throw new ValidationError('The picture is empty');
  try {
    const image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
    const meta = await image.metadata();
    // SVG, GIF, TIFF and HEIC are readable by the library but not what we accept.
    if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) {
      throw new ValidationError('Choose a JPEG, PNG or WebP picture');
    }
    if ((meta.pages ?? 1) > 1) {
      throw new ValidationError('Animated pictures are not supported. Choose a still picture.');
    }
    const { data, info } = await image
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('That file could not be read as a picture. Try another one.');
  }
}

/** Where a product's picture is stored. A fresh name each time, so a replaced picture is never served stale. */
export function newImagePath(businessId: string, productId: string): string {
  return `${businessId}/${productId}/${randomUUID()}.webp`;
}

let bucketReady: Promise<void> | null = null;

/** Creates the private bucket the first time it is needed (a no-op if it exists). */
export function ensureProductImageBucket(service: SupabaseClient): Promise<void> {
  bucketReady ??= (async () => {
    const existing = await service.storage.getBucket(PRODUCT_IMAGE_BUCKET);
    if (existing.data) return;
    const created = await service.storage.createBucket(PRODUCT_IMAGE_BUCKET, {
      public: false,
      allowedMimeTypes: ['image/webp'],
      fileSizeLimit: 1024 * 1024,
    });
    // Another request may have created it a moment ago; that is fine.
    if (created.error && !/already exists|duplicate/i.test(created.error.message)) {
      throw created.error;
    }
  })().catch((error) => {
    bucketReady = null; // try again next time
    throw error;
  });
  return bucketReady;
}

export async function uploadProductImage(
  service: SupabaseClient,
  path: string,
  data: Buffer,
): Promise<void> {
  await ensureProductImageBucket(service);
  const { error } = await service.storage
    .from(PRODUCT_IMAGE_BUCKET)
    .upload(path, data, { contentType: 'image/webp', cacheControl: '3600', upsert: false });
  if (error) throw new Error(`Could not store the picture: ${error.message}`);
}

/** Best effort: a leftover file is harmless, so failures are not allowed to break the request. */
export async function removeProductImage(service: SupabaseClient, path: string): Promise<void> {
  try {
    await service.storage.from(PRODUCT_IMAGE_BUCKET).remove([path]);
  } catch {
    // ignored on purpose
  }
}

/**
 * Short-lived links the browser can load directly. A product with no picture,
 * or a picture that cannot be signed, simply has no link.
 */
export async function signProductImages(
  service: SupabaseClient,
  paths: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return new Map();
  try {
    await ensureProductImageBucket(service);
    const { data, error } = await service.storage
      .from(PRODUCT_IMAGE_BUCKET)
      .createSignedUrls(unique, SIGNED_URL_SECONDS);
    if (error || !data) return new Map();
    const urls = new Map<string, string>();
    for (const item of data) {
      if (item.path && item.signedUrl && !item.error) urls.set(item.path, item.signedUrl);
    }
    return urls;
  } catch {
    // Pictures are a nicety: never fail the whole product list because of them.
    return new Map();
  }
}
