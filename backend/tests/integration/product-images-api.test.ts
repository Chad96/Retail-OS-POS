import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_IMAGE_BUCKET } from '../../src/core/storage/product-images.js';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

describe('product pictures', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let service: SupabaseClient;

  let owner: TestUser;
  let cashier: TestUser;
  let rival: TestUser;
  let businessA: string;
  let businessB: string;
  let taxStandard: string;
  let taxStandardB: string;
  let seq = 0;

  const png = (width = 1200, height = 900) =>
    sharp({ create: { width, height, channels: 3, background: '#2266cc' } })
      .png()
      .toBuffer();

  async function call(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    o: {
      token?: string;
      business?: string;
      body?: unknown;
      raw?: Buffer | string;
      type?: string;
    } = {},
  ) {
    const headers: Record<string, string> = {};
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.business) headers['x-business-id'] = o.business;
    if (o.raw !== undefined) headers['content-type'] = o.type ?? 'image/png';
    const response = await app.inject({
      method,
      url,
      headers,
      ...(o.raw !== undefined
        ? { payload: o.raw }
        : o.body !== undefined
          ? { payload: o.body as object }
          : {}),
    });
    const isJson = response.headers['content-type']?.toString().includes('application/json');
    return {
      status: response.statusCode,
      text: response.body,
      json: (isJson && response.body ? JSON.parse(response.body) : undefined) as any,
    };
  }

  const asOwner = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    raw?: Buffer | string,
    type?: string,
    body?: unknown,
  ) => call(method, url, { token: owner.token, business: businessA, raw, type, body });
  const upload = (productId: string, raw: Buffer | string, type = 'image/png') =>
    asOwner('PUT', `/v1/products/${productId}/image`, raw, type);

  async function makeProduct(business: 'A' | 'B' = 'A') {
    const token = business === 'A' ? owner.token : rival.token;
    const id = business === 'A' ? businessA : businessB;
    const res = await call('POST', '/v1/products', {
      token,
      business: id,
      body: {
        name: `Pictured ${++seq}`,
        taxCategoryId: business === 'A' ? taxStandard : taxStandardB,
        sku: `PIC-${seq}-${Math.random().toString(36).slice(2, 6)}`.toUpperCase(),
        sellingPriceCents: 1000,
      },
    });
    expect(res.status, res.text).toBe(201);
    return res.json.productId as string;
  }

  const storedFiles = async (business: string, product: string) => {
    const { data, error } = await service.storage
      .from(PRODUCT_IMAGE_BUCKET)
      .list(`${business}/${product}`);
    expect(error).toBeNull();
    return (data ?? []).map((f) => f.name);
  };

  const fetchImage = async (url: string) => {
    const res = await fetch(url);
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      body: Buffer.from(await res.arrayBuffer()),
    };
  };

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    app = await buildTestApp(local);
    [owner, cashier, rival] = await Promise.all([
      createTestUser(local, 'img-owner'),
      createTestUser(local, 'img-cashier'),
      createTestUser(local, 'img-rival'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Pictures Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Pictures Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    const roles = await asOwner('GET', '/v1/roles');
    const invite = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: {
        email: cashier.email,
        roleId: roles.json.find((r: any) => r.key === 'cashier').id,
        allBranches: true,
      },
    });
    await call('POST', '/v1/invitations/accept', {
      token: cashier.token,
      body: { token: invite.json.token },
    });

    const taxes = (path: { token: string; business: string }) =>
      call('GET', '/v1/tax-categories', path).then(
        (r) => r.json.find((t: any) => t.treatment === 'standard').id,
      );
    taxStandard = await taxes({ token: owner.token, business: businessA });
    taxStandardB = await taxes({ token: rival.token, business: businessB });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('uploading', () => {
    it('stores a shrunken WebP and shows it on the product, in the list and in detail', async () => {
      const productId = await makeProduct();
      const res = await upload(productId, await png(2400, 1200));
      expect(res.status, res.text).toBe(200);
      expect(res.json.imageUrl).toMatch(/^https?:\/\//);

      const image = await fetchImage(res.json.imageUrl);
      expect(image.status).toBe(200);
      expect(image.type).toContain('image/webp');
      const meta = await sharp(image.body).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['webp', 800, 400]);

      const detail = await asOwner('GET', `/v1/products/${productId}`);
      expect(detail.json.imageUrl).toMatch(/^https?:\/\//);
      const list = await asOwner('GET', `/v1/products?pageSize=100`);
      const listed = list.json.items.find((p: any) => p.id === productId);
      expect(listed.imageUrl).toMatch(/^https?:\/\//);

      const files = await storedFiles(businessA, productId);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/\.webp$/);
    });

    it('has no picture link for a product without one', async () => {
      const productId = await makeProduct();
      expect((await asOwner('GET', `/v1/products/${productId}`)).json.imageUrl).toBeNull();
      const list = await asOwner('GET', '/v1/products?pageSize=100');
      expect(list.json.items.find((p: any) => p.id === productId).imageUrl).toBeNull();
    });

    it('replaces the picture and deletes the old file', async () => {
      const productId = await makeProduct();
      const first = await upload(productId, await png(400, 400));
      const second = await upload(productId, await png(300, 500));
      expect(second.status).toBe(200);
      expect(second.json.imageUrl).not.toBe(first.json.imageUrl);

      expect(await storedFiles(businessA, productId)).toHaveLength(1);
      expect((await fetchImage(first.json.imageUrl)).status).not.toBe(200); // the old one is gone
      const current = await fetchImage(second.json.imageUrl);
      expect(current.status).toBe(200);
      const meta = await sharp(current.body).metadata();
      expect([meta.width, meta.height]).toEqual([300, 500]);
    });

    it('removes the picture', async () => {
      const productId = await makeProduct();
      const uploaded = await upload(productId, await png());
      const del = await asOwner('DELETE', `/v1/products/${productId}/image`);
      expect(del.status).toBe(204);
      expect((await asOwner('GET', `/v1/products/${productId}`)).json.imageUrl).toBeNull();
      expect(await storedFiles(businessA, productId)).toEqual([]);
      expect((await fetchImage(uploaded.json.imageUrl)).status).not.toBe(200);
      // Removing again is harmless.
      expect((await asOwner('DELETE', `/v1/products/${productId}/image`)).status).toBe(204);
    });

    it('records who changed a picture in the audit log', async () => {
      const productId = await makeProduct();
      await upload(productId, await png());
      await asOwner('DELETE', `/v1/products/${productId}/image`);
      const audit = await service
        .from('audit_log')
        .select('action')
        .eq('entity_id', productId)
        .in('action', ['product.image_set', 'product.image_removed'])
        .order('created_at');
      expect(audit.data?.map((a) => a.action)).toEqual([
        'product.image_set',
        'product.image_removed',
      ]);
    });

    it('strips metadata from what is stored', async () => {
      const productId = await makeProduct();
      const photo = await sharp({
        create: { width: 200, height: 200, channels: 3, background: '#fff' },
      })
        .jpeg()
        .withExif({ IFD0: { Make: 'SecretCam' } })
        .toBuffer();
      const res = await upload(productId, photo, 'image/jpeg');
      expect(res.status, res.text).toBe(200);
      const stored = await fetchImage(res.json.imageUrl);
      expect(stored.body.toString('latin1')).not.toContain('SecretCam');
    });
  });

  describe('refusing bad uploads', () => {
    it('refuses things that are not pictures, whatever they claim to be', async () => {
      const productId = await makeProduct();
      for (const [label, bytes] of [
        ['text', Buffer.from('just some text')],
        ['html', Buffer.from('<html><script>alert(1)</script></html>')],
        ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>')],
        [
          'gif',
          await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } })
            .gif()
            .toBuffer(),
        ],
      ] as Array<[string, Buffer]>) {
        const res = await upload(productId, bytes, 'image/png');
        expect(res.status, label).toBe(400);
      }
      expect(await storedFiles(businessA, productId)).toEqual([]);
      expect((await asOwner('GET', `/v1/products/${productId}`)).json.imageUrl).toBeNull();
    });

    it('refuses other content types and empty bodies', async () => {
      const productId = await makeProduct();
      // Plain text is parsed as text, then refused by the route; other types have no parser at all.
      expect((await upload(productId, await png(), 'text/plain')).status).toBe(400);
      expect((await upload(productId, await png(), 'application/octet-stream')).status).toBe(415);
      expect((await upload(productId, await png(), 'image/gif')).status).toBe(415);
      expect((await upload(productId, Buffer.alloc(0))).status).toBe(400);
      const json = await asOwner('PUT', `/v1/products/${productId}/image`, undefined, undefined, {
        a: 1,
      });
      expect(json.status).toBe(400);
    });

    it('refuses pictures over 5 MB', async () => {
      const productId = await makeProduct();
      const huge = Buffer.concat([await png(), Buffer.alloc(5 * 1024 * 1024 + 10)]);
      expect((await upload(productId, huge)).status).toBe(413);
      expect(await storedFiles(businessA, productId)).toEqual([]);
    });

    it('keeps the old picture when a replacement is refused', async () => {
      const productId = await makeProduct();
      const good = await upload(productId, await png());
      expect((await upload(productId, Buffer.from('not a picture'))).status).toBe(400);
      expect((await fetchImage(good.json.imageUrl)).status).toBe(200);
      expect(await storedFiles(businessA, productId)).toHaveLength(1);
    });

    it('refuses an enormous picture hidden in a small file', async () => {
      const productId = await makeProduct();
      const bomb = await sharp({
        create: { width: 6000, height: 6000, channels: 3, background: '#000' },
      })
        .png({ compressionLevel: 9 })
        .toBuffer();
      expect(bomb.length).toBeLessThan(1_000_000);
      expect((await upload(productId, bomb)).status).toBe(400);
    });
  });

  describe('who can change pictures', () => {
    it('lets a cashier see pictures but not change them', async () => {
      const productId = await makeProduct();
      await upload(productId, await png());

      const asCashier = (method: 'GET' | 'PUT' | 'DELETE', url: string, raw?: Buffer) =>
        call(method, url, { token: cashier.token, business: businessA, raw });
      const detail = await asCashier('GET', `/v1/products/${productId}`);
      expect(detail.status).toBe(200);
      expect(detail.json.imageUrl).toMatch(/^https?:\/\//);
      expect((await asCashier('PUT', `/v1/products/${productId}/image`, await png())).status).toBe(
        403,
      );
      expect((await asCashier('DELETE', `/v1/products/${productId}/image`)).status).toBe(403);
      expect(await storedFiles(businessA, productId)).toHaveLength(1);
    });

    it('needs a token', async () => {
      const productId = await makeProduct();
      expect(
        (
          await call('PUT', `/v1/products/${productId}/image`, {
            business: businessA,
            raw: await png(),
          })
        ).status,
      ).toBe(401);
      expect(
        (await call('DELETE', `/v1/products/${productId}/image`, { business: businessA })).status,
      ).toBe(401);
    });

    it('never crosses businesses', async () => {
      const mine = await makeProduct('A');
      const theirs = await makeProduct('B');
      const asRival = (method: 'PUT' | 'DELETE', url: string, raw?: Buffer) =>
        call(method, url, { token: rival.token, business: businessB, raw });

      // The rival cannot put a picture on, or remove one from, a product in A...
      await upload(mine, await png());
      expect((await asRival('PUT', `/v1/products/${mine}/image`, await png())).status).toBe(404);
      expect((await asRival('DELETE', `/v1/products/${mine}/image`)).status).toBe(404);
      expect(await storedFiles(businessA, mine)).toHaveLength(1);
      // ...and A's owner cannot reach B's product either.
      expect((await upload(theirs, await png())).status).toBe(404);
      // A's header with the rival's token is refused outright.
      const header = await call('PUT', `/v1/products/${mine}/image`, {
        token: rival.token,
        business: businessA,
        raw: await png(),
      });
      expect(header.status).toBe(403);
      expect(await storedFiles(businessB, theirs)).toEqual([]);
    });
  });

  describe('storage', () => {
    it('is private: a picture cannot be read without a signed link', async () => {
      const productId = await makeProduct();
      await upload(productId, await png());
      const [name] = await storedFiles(businessA, productId);
      const path = `${businessA}/${productId}/${name}`;

      const open = await fetch(
        `${local.url}/storage/v1/object/public/${PRODUCT_IMAGE_BUCKET}/${path}`,
      );
      expect(open.status).not.toBe(200);
      const anon = await fetch(`${local.url}/storage/v1/object/${PRODUCT_IMAGE_BUCKET}/${path}`, {
        headers: { apikey: local.anonKey, authorization: `Bearer ${owner.token}` },
      });
      expect(anon.status).not.toBe(200);
    });

    it('only lets the backend point a product at a path inside its own business and product', async () => {
      const mine = await makeProduct('A');
      const theirs = await makeProduct('B');
      const set = (productId: string, path: string | null, business = businessA, actor = owner) =>
        service.rpc('set_product_image', {
          p_actor: actor.id,
          p_business_id: business,
          p_product_id: productId,
          p_path: path,
        });

      const good = `${businessA}/${mine}/abc123.webp`;
      expect((await set(mine, good)).error).toBeNull();
      expect((await set(mine, `${businessB}/${mine}/abc123.webp`)).error?.code).toBe('RO004');
      expect((await set(mine, `${businessA}/${theirs}/abc123.webp`)).error?.code).toBe('RO004');
      expect((await set(mine, `${businessA}/${mine}/../../x.webp`)).error?.code).toBe('RO004');
      expect((await set(mine, `${businessA}/${mine}/evil.html`)).error?.code).toBe('RO004');
      expect((await set(theirs, `${businessB}/${theirs}/abc.webp`, businessA)).error?.code).toBe(
        'RO002',
      );
      expect((await set(mine, null, businessA, rival)).error?.code).toBe('RO001');
      expect((await set(mine, null)).data).toBe(good); // returns what it replaced
    });

    it('cannot be changed from a browser', async () => {
      const productId = await makeProduct();
      const { createClient } = await import('@supabase/supabase-js');
      const browser = createClient(local.url, local.anonKey, {
        global: { headers: { Authorization: `Bearer ${owner.token}` } },
        auth: { persistSession: false },
      });
      const update = await browser
        .from('products')
        .update({ image_path: `${businessA}/${productId}/x.webp` })
        .eq('id', productId);
      expect(update.error).not.toBeNull();
      const rpc = await browser.rpc('set_product_image', {
        p_actor: owner.id,
        p_business_id: businessA,
        p_product_id: productId,
        p_path: null,
      });
      expect(rpc.error).not.toBeNull();
    });
  });
});
