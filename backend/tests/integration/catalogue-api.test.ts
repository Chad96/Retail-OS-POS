import type { FastifyInstance } from 'fastify';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

interface CallOptions {
  token?: string;
  business?: string;
  body?: unknown;
}

describe('catalogue API', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let service: SupabaseClient;

  let owner: TestUser;
  let manager: TestUser;
  let cashier: TestUser;
  let rival: TestUser; // owner of another business
  let businessA: string;
  let businessB: string;
  let roles: Record<string, string>;
  let tax: Record<string, { id: string; currentRateBps: number | null }>;
  let seq = 0;

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    o: CallOptions = {},
  ) {
    const headers: Record<string, string> = {};
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.business) headers['x-business-id'] = o.business;
    const response = await app.inject({
      method,
      url,
      headers,
      ...(o.body !== undefined ? { payload: o.body as object } : {}),
    });
    return {
      status: response.statusCode,
      text: response.body,
      json: (response.body ? JSON.parse(response.body) : undefined) as any,
    };
  }

  const asOwner = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    call(method, url, { token: owner.token, business: businessA, body });
  const asCashier = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    call(method, url, { token: cashier.token, business: businessA, body });
  const asRival = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    call(method, url, { token: rival.token, business: businessB, body });

  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;

  const productBody = (overrides: Record<string, unknown> = {}) => ({
    name: unique('Product'),
    taxCategoryId: tax.standard!.id,
    sku: unique('SKU').toUpperCase(),
    sellingPriceCents: 4999,
    costPriceCents: 2500,
    ...overrides,
  });

  async function makeProduct(overrides: Record<string, unknown> = {}) {
    const res = await asOwner('POST', '/v1/products', productBody(overrides));
    expect(res.status, res.text).toBe(201);
    return res.json as { productId: string; variantId: string };
  }

  async function join(user: TestUser, role: string) {
    const invite = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: { email: user.email, roleId: roles[role], allBranches: true },
    });
    expect(invite.status).toBe(201);
    const accept = await call('POST', '/v1/invitations/accept', {
      token: user.token,
      body: { token: invite.json.token },
    });
    expect(accept.status).toBe(200);
  }

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    app = await buildTestApp(local);
    [owner, manager, cashier, rival] = await Promise.all([
      createTestUser(local, 'cp-owner'),
      createTestUser(local, 'cp-manager'),
      createTestUser(local, 'cp-cashier'),
      createTestUser(local, 'cp-rival'),
    ]);

    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Catalogue API Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Rival Retail', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    const roleList = await asOwner('GET', '/v1/roles');
    roles = Object.fromEntries(roleList.json.map((r: any) => [r.key, r.id]));
    await join(manager, 'manager');
    await join(cashier, 'cashier');

    const taxList = await asOwner('GET', '/v1/tax-categories');
    tax = {};
    for (const t of taxList.json) {
      tax[t.treatment] = { id: t.id, currentRateBps: t.currentRateBps };
    }
  });

  afterAll(async () => {
    await app.close();
  });

  describe('VAT categories', () => {
    it('start with Standard, Zero-rated and Exempt, with the rate in force today', async () => {
      const res = await asOwner('GET', '/v1/tax-categories');
      expect(res.status).toBe(200);
      expect(res.json.map((t: any) => t.name).sort()).toEqual([
        'Exempt',
        'Standard rate',
        'Zero-rated',
      ]);
      expect(tax.standard?.currentRateBps).toBe(1500);
      expect(tax.zero_rated?.currentRateBps).toBe(0);
      expect(tax.exempt?.currentRateBps).toBe(0);
    });

    it('can be read by cashiers but changed only by people who manage the business', async () => {
      expect((await asCashier('GET', '/v1/tax-categories')).status).toBe(200);
      const body = { rateBps: 1600, effectiveFrom: '2027-01-01' };
      const path = `/v1/tax-categories/${tax.standard!.id}/rates`;
      expect((await asCashier('POST', path, body)).status).toBe(403);
      expect(
        (await call('POST', path, { token: manager.token, business: businessA, body })).status,
      ).toBe(403);
    });

    it('add a new dated rate while keeping the current one until it starts', async () => {
      const future = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);
      const add = await asOwner('POST', `/v1/tax-categories/${tax.standard!.id}/rates`, {
        rateBps: 1550,
        effectiveFrom: future,
      });
      expect(add.status).toBe(204);

      const list = await asOwner('GET', '/v1/tax-categories');
      const standard = list.json.find((t: any) => t.id === tax.standard!.id);
      expect(standard.currentRateBps).toBe(1500); // the new rate has not started yet
      expect(standard.rates.map((r: any) => r.rateBps)).toEqual([1500, 1550]);
      expect(standard.rates[1].effectiveFrom).toBe(future);

      const again = await asOwner('POST', `/v1/tax-categories/${tax.standard!.id}/rates`, {
        rateBps: 1600,
        effectiveFrom: future,
      });
      expect(again.status).toBe(409);
    });

    it('enforces the rules for zero-rated and exempt categories', async () => {
      const res = await asOwner('POST', `/v1/tax-categories/${tax.zero_rated!.id}/rates`, {
        rateBps: 500,
        effectiveFrom: '2027-06-01',
      });
      expect(res.status).toBe(400);
    });

    it('lets an owner create another category', async () => {
      const name = unique('Reduced');
      const res = await asOwner('POST', '/v1/tax-categories', {
        name,
        treatment: 'standard',
        rateBps: 700,
      });
      expect(res.status).toBe(201);
      const list = await asOwner('GET', '/v1/tax-categories');
      expect(list.json.find((t: any) => t.name === name)?.currentRateBps).toBe(700);
      const dupe = await asOwner('POST', '/v1/tax-categories', {
        name,
        treatment: 'standard',
        rateBps: 700,
      });
      expect(dupe.status).toBe(409);
    });
  });

  describe('categories', () => {
    it('can be created, renamed, archived and listed', async () => {
      const name = unique('Drinks');
      const created = await asOwner('POST', '/v1/categories', { name });
      expect(created.status).toBe(201);
      const id = created.json.id;

      const renamed = await asOwner('PATCH', `/v1/categories/${id}`, { name: `${name} (cold)` });
      expect(renamed.json.name).toBe(`${name} (cold)`);

      expect((await asOwner('GET', '/v1/categories')).json.map((c: any) => c.id)).toContain(id);
      await asOwner('PATCH', `/v1/categories/${id}`, { isActive: false });
      expect((await asOwner('GET', '/v1/categories')).json.map((c: any) => c.id)).not.toContain(id);
      expect(
        (await asOwner('GET', '/v1/categories?includeArchived=true')).json.map((c: any) => c.id),
      ).toContain(id);
    });

    it('reject duplicate names (any letter case) with a clear message', async () => {
      const name = unique('Snacks');
      await asOwner('POST', '/v1/categories', { name });
      const dupe = await asOwner('POST', '/v1/categories', { name: name.toUpperCase() });
      expect(dupe.status).toBe(409);
      expect(dupe.json.error.message).toMatch(/category with that name already exists/);
    });

    it('are readable by cashiers but not changeable, and are private to each business', async () => {
      const created = await asOwner('POST', '/v1/categories', { name: unique('Private') });
      expect((await asCashier('GET', '/v1/categories')).status).toBe(200);
      expect((await asCashier('POST', '/v1/categories', { name: 'x' })).status).toBe(403);
      expect(
        (await asCashier('PATCH', `/v1/categories/${created.json.id}`, { name: 'x' })).status,
      ).toBe(403);

      expect((await asRival('GET', '/v1/categories')).json.map((c: any) => c.id)).not.toContain(
        created.json.id,
      );
      expect(
        (await asRival('PATCH', `/v1/categories/${created.json.id}`, { name: 'Hijacked' })).status,
      ).toBe(404);
    });
  });

  describe('creating products', () => {
    it('creates a product with a default variant, a barcode and a cost in one step', async () => {
      const created = await asOwner(
        'POST',
        '/v1/products',
        productBody({
          name: 'Rooibos tea 80s',
          sku: 'TEA-080',
          sellingPriceCents: 4999,
          costPriceCents: 3000,
          barcodes: ['6001234500011'],
          description: 'Box of 80 teabags',
        }),
      );
      expect(created.status).toBe(201);

      const detail = await asOwner('GET', `/v1/products/${created.json.productId}`);
      expect(detail.status).toBe(200);
      expect(detail.json).toMatchObject({
        name: 'Rooibos tea 80s',
        description: 'Box of 80 teabags',
        unit: 'each',
        trackStock: true,
        isActive: true,
        version: 1,
        taxCategory: { name: 'Standard rate', treatment: 'standard', currentRateBps: 1500 },
      });
      expect(detail.json.variants).toHaveLength(1);
      expect(detail.json.variants[0]).toMatchObject({
        sku: 'TEA-080',
        isDefault: true,
        sellingPriceCents: 4999,
        costPriceCents: 3000,
        barcodes: [{ code: '6001234500011' }],
      });
    });

    it('works out the VAT contained in the VAT-inclusive price from the category rate', async () => {
      const standard = await makeProduct({ sellingPriceCents: 11_500 });
      const zero = await makeProduct({
        taxCategoryId: tax.zero_rated!.id,
        sellingPriceCents: 11_500,
      });
      const exempt = await makeProduct({
        taxCategoryId: tax.exempt!.id,
        sellingPriceCents: 11_500,
      });

      const vat = async (id: string) =>
        (await asOwner('GET', `/v1/products/${id}`)).json.variants[0].vat;
      expect(await vat(standard.productId)).toEqual({
        rateBps: 1500,
        amountCents: 1500,
        exclusiveCents: 10_000,
      });
      expect(await vat(zero.productId)).toEqual({
        rateBps: 0,
        amountCents: 0,
        exclusiveCents: 11_500,
      });
      expect(await vat(exempt.productId)).toEqual({
        rateBps: 0,
        amountCents: 0,
        exclusiveCents: 11_500,
      });
    });

    it('supports weighed goods with a unit and untracked items', async () => {
      const kg = await makeProduct({ unit: 'kg', trackStock: false });
      const detail = await asOwner('GET', `/v1/products/${kg.productId}`);
      expect(detail.json).toMatchObject({ unit: 'kg', trackStock: false });
    });

    it('rejects duplicate SKUs and barcodes with specific messages, leaving nothing behind', async () => {
      const first = await makeProduct({ sku: 'DUP-1', barcodes: ['6009990000011'] });
      expect(first.productId).toBeTruthy();

      const sku = await asOwner('POST', '/v1/products', productBody({ sku: 'dup-1' }));
      expect(sku.status).toBe(409);
      expect(sku.json.error.message).toMatch(/SKU is already used/);

      const name = unique('Orphan');
      const barcode = await asOwner(
        'POST',
        '/v1/products',
        productBody({ name, barcodes: ['6009990000011'] }),
      );
      expect(barcode.status).toBe(409);
      expect(barcode.json.error.message).toMatch(/barcode is already assigned/);
      const search = await asOwner(
        'GET',
        `/v1/products?query=${encodeURIComponent(name)}&status=all`,
      );
      expect(search.json.total).toBe(0);
    });

    it('allows another business to use the same SKU and barcode', async () => {
      await makeProduct({ sku: 'SHARED-1', barcodes: ['6008880000011'] });
      const rivalTax = (await asRival('GET', '/v1/tax-categories')).json.find(
        (t: any) => t.treatment === 'standard',
      );
      const res = await asRival('POST', '/v1/products', {
        name: 'Rival item',
        taxCategoryId: rivalTax.id,
        sku: 'shared-1',
        sellingPriceCents: 100,
        barcodes: ['6008880000011'],
      });
      expect(res.status).toBe(201);
    });

    it('refuses a category or VAT category from another business', async () => {
      const rivalCategory = await asRival('POST', '/v1/categories', { name: unique('Rival cat') });
      const res = await asOwner(
        'POST',
        '/v1/products',
        productBody({ categoryId: rivalCategory.json.id }),
      );
      expect(res.status).toBe(400);
      const rivalTax = (await asRival('GET', '/v1/tax-categories')).json[0];
      const res2 = await asOwner(
        'POST',
        '/v1/products',
        productBody({ taxCategoryId: rivalTax.id }),
      );
      expect(res2.status).toBe(400);
    });

    it('validates input and ignores nothing: unknown fields are rejected', async () => {
      for (const bad of [
        { sellingPriceCents: -1 },
        { sellingPriceCents: 19.99 },
        { sellingPriceCents: 10_000_000_000 },
        { sellingPriceCents: '4999' },
        { sku: 'has space' },
        { name: '   ' },
        { taxCategoryId: 'standard' },
        { unit: 'furlong' },
        { barcodes: ['ab'] },
        { businessId: businessB },
        { isActive: true },
      ]) {
        const res = await asOwner('POST', '/v1/products', productBody(bad));
        expect(res.status, JSON.stringify(bad)).toBe(400);
      }
    });
  });

  describe('permissions and cost prices', () => {
    it('lets cashiers look but not touch, and never shows them cost prices', async () => {
      const made = await makeProduct({ costPriceCents: 1234 });

      const detail = await asCashier('GET', `/v1/products/${made.productId}`);
      expect(detail.status).toBe(200);
      expect(detail.json.variants[0].costPriceCents).toBeNull();
      expect(detail.text).not.toContain('1234');

      const list = await asCashier('GET', '/v1/products?pageSize=100');
      expect(list.status).toBe(200);
      expect(list.json.items.every((p: any) => p.defaultVariant?.costPriceCents === null)).toBe(
        true,
      );

      const lookup = await asCashier(
        'GET',
        `/v1/variants/lookup?code=${detail.json.variants[0].sku}`,
      );
      expect(lookup.status).toBe(200);
      expect(lookup.json.variant.costPriceCents).toBeNull();

      expect((await asCashier('POST', '/v1/products', productBody())).status).toBe(403);
      expect(
        (await asCashier('PATCH', `/v1/products/${made.productId}`, { name: 'x' })).status,
      ).toBe(403);
      expect(
        (await asCashier('PATCH', `/v1/variants/${made.variantId}`, { sellingPriceCents: 1 }))
          .status,
      ).toBe(403);
      expect(
        (
          await asCashier('POST', `/v1/variants/${made.variantId}/barcodes`, {
            code: '6007770000011',
          })
        ).status,
      ).toBe(403);
    });

    it('shows cost prices to owners and managers', async () => {
      const made = await makeProduct({ costPriceCents: 777 });
      const asManager = await call('GET', `/v1/products/${made.productId}`, {
        token: manager.token,
        business: businessA,
      });
      expect(asManager.json.variants[0].costPriceCents).toBe(777);
      const asOwnerRes = await asOwner('GET', `/v1/products/${made.productId}`);
      expect(asOwnerRes.json.variants[0].costPriceCents).toBe(777);
    });

    it('lets managers create and edit products', async () => {
      const created = await call('POST', '/v1/products', {
        token: manager.token,
        business: businessA,
        body: productBody(),
      });
      expect(created.status).toBe(201);
    });
  });

  describe('search and pagination', () => {
    const tag = `srch${Math.random().toString(36).slice(2, 7)}`;
    let categoryId: string;

    beforeAll(async () => {
      categoryId = (await asOwner('POST', '/v1/categories', { name: unique('Searchable') })).json
        .id;
      for (let i = 1; i <= 7; i += 1) {
        await makeProduct({
          name: `${tag} Widget ${String(i).padStart(2, '0')}`,
          sku: `${tag}-W${i}`.toUpperCase(),
          barcodes: [
            `7${String(i).padStart(2, '0')}${tag.length}0000000${i}`
              .replace(/[^0-9]/g, '')
              .padEnd(10, '0'),
          ],
          categoryId: i <= 3 ? categoryId : null,
        });
      }
      await makeProduct({ name: `${tag} 100% cotton`, sku: `${tag}-COT` });
      await makeProduct({ name: `${tag} under_score`, sku: `${tag}-US` });
    });

    it('finds products by name, ignoring letter case and matching anywhere', async () => {
      const res = await asOwner('GET', `/v1/products?query=${tag.toUpperCase()}%20widget`);
      expect(res.json.total).toBe(7);
    });

    it('finds products by SKU', async () => {
      const res = await asOwner('GET', `/v1/products?query=${tag}-w3`);
      expect(res.json.items.map((p: any) => p.defaultVariant.sku)).toEqual([
        `${tag}-W3`.toUpperCase(),
      ]);
    });

    it('finds products by barcode prefix', async () => {
      const probe = await asOwner('GET', `/v1/products?query=${tag}%20widget&pageSize=1`);
      const id = probe.json.items[0].id;
      const detail = await asOwner('GET', `/v1/products/${id}`);
      const code = detail.json.variants[0].barcodes[0].code as string;
      const res = await asOwner('GET', `/v1/products?query=${code.slice(0, 8)}`);
      expect(res.json.items.map((p: any) => p.id)).toContain(id);
    });

    it('treats % and _ as ordinary characters, not wildcards', async () => {
      const percent = await asOwner('GET', `/v1/products?query=${encodeURIComponent('100%')}`);
      expect(percent.json.items.map((p: any) => p.name)).toEqual([`${tag} 100% cotton`]);
      const underscore = await asOwner(
        'GET',
        `/v1/products?query=${encodeURIComponent('under_score')}`,
      );
      expect(underscore.json.total).toBe(1);
      const lone = await asOwner('GET', `/v1/products?query=${encodeURIComponent('%')}`);
      expect(lone.json.items.map((p: any) => p.name)).toEqual([`${tag} 100% cotton`]);
      const wild = await asOwner('GET', `/v1/products?query=${encodeURIComponent('wid_et')}`);
      expect(wild.json.total).toBe(0);
    });

    it('is safe against filter-injection style input', async () => {
      for (const nasty of [`x'); drop table products;--`, 'a,b)or(c', '*', '(', 'name.eq.1']) {
        const res = await asOwner('GET', `/v1/products?query=${encodeURIComponent(nasty)}`);
        expect(res.status, nasty).toBe(200);
      }
    });

    it('filters by category and pages through results in name order with an exact total', async () => {
      const byCategory = await asOwner('GET', `/v1/products?categoryId=${categoryId}`);
      expect(byCategory.json.total).toBe(3);

      const page1 = await asOwner('GET', `/v1/products?query=${tag}%20widget&pageSize=3&page=1`);
      const page2 = await asOwner('GET', `/v1/products?query=${tag}%20widget&pageSize=3&page=2`);
      const page3 = await asOwner('GET', `/v1/products?query=${tag}%20widget&pageSize=3&page=3`);
      expect(page1.json).toMatchObject({ total: 7, page: 1, pageSize: 3 });
      expect(page1.json.items.map((p: any) => p.name)).toEqual([
        `${tag} Widget 01`,
        `${tag} Widget 02`,
        `${tag} Widget 03`,
      ]);
      expect(page2.json.items).toHaveLength(3);
      expect(page3.json.items.map((p: any) => p.name)).toEqual([`${tag} Widget 07`]);

      const beyond = await asOwner('GET', `/v1/products?query=${tag}%20widget&pageSize=3&page=9`);
      expect(beyond.json.items).toEqual([]);
      expect(beyond.json.total).toBe(7);
    });

    it('shows archived products only when asked', async () => {
      const made = await makeProduct({ name: `${tag} Retired` });
      await asOwner('PATCH', `/v1/products/${made.productId}`, { isActive: false });

      expect((await asOwner('GET', `/v1/products?query=${tag}%20retired`)).json.total).toBe(0);
      expect(
        (await asOwner('GET', `/v1/products?query=${tag}%20retired&status=archived`)).json.total,
      ).toBe(1);
      expect(
        (await asOwner('GET', `/v1/products?query=${tag}%20retired&status=all`)).json.total,
      ).toBe(1);
    });

    it("never returns another business's products", async () => {
      const res = await asRival('GET', `/v1/products?query=${tag}&status=all`);
      expect(res.json.total).toBe(0);
    });

    it('summarises price ranges across active variants', async () => {
      const made = await makeProduct({ name: `${tag} Ranged`, sellingPriceCents: 1000 });
      await asOwner('POST', `/v1/products/${made.productId}/variants`, {
        name: 'Large',
        sku: unique('RNG').toUpperCase(),
        sellingPriceCents: 2500,
      });
      const res = await asOwner('GET', `/v1/products?query=${tag}%20ranged`);
      expect(res.json.items[0]).toMatchObject({
        variantCount: 2,
        priceFromCents: 1000,
        priceToCents: 2500,
      });
    });
  });

  describe('editing', () => {
    it('renames, recategorises, changes VAT category, clears the category and archives', async () => {
      const cat = (await asOwner('POST', '/v1/categories', { name: unique('Edit cat') })).json.id;
      const made = await makeProduct({ categoryId: cat });

      const edit = await asOwner('PATCH', `/v1/products/${made.productId}`, {
        name: 'Renamed product',
        description: 'New text',
        taxCategoryId: tax.zero_rated!.id,
        unit: 'kg',
        trackStock: false,
      });
      expect(edit.status).toBe(204);
      const detail = await asOwner('GET', `/v1/products/${made.productId}`);
      expect(detail.json).toMatchObject({
        name: 'Renamed product',
        description: 'New text',
        unit: 'kg',
        trackStock: false,
        version: 2,
        taxCategory: { treatment: 'zero_rated' },
        category: { id: cat },
      });

      await asOwner('PATCH', `/v1/products/${made.productId}`, {
        categoryId: null,
        description: null,
      });
      const cleared = await asOwner('GET', `/v1/products/${made.productId}`);
      expect(cleared.json.category).toBeNull();
      expect(cleared.json.description).toBeNull();
    });

    it('reports 404 for unknown products and 400 for malformed ids', async () => {
      expect(
        (await asOwner('PATCH', '/v1/products/00000000-0000-4000-8000-000000000000', { name: 'x' }))
          .status,
      ).toBe(404);
      expect(
        (await asOwner('GET', '/v1/products/00000000-0000-4000-8000-000000000000')).status,
      ).toBe(404);
      expect((await asOwner('GET', '/v1/products/not-a-uuid')).status).toBe(400);
      expect((await asOwner('PATCH', '/v1/products/not-a-uuid', { name: 'x' })).status).toBe(400);
    });

    it('adds and edits variants, with price and cost changes recorded with before/after', async () => {
      const made = await makeProduct({ sellingPriceCents: 1000, costPriceCents: 600 });

      const variant = await asOwner('POST', `/v1/products/${made.productId}/variants`, {
        name: '500ml',
        sku: unique('VAR').toUpperCase(),
        sellingPriceCents: 2000,
        costPriceCents: 1100,
        barcodes: [`7300${String(++seq).padStart(9, '0')}`],
      });
      expect(variant.status).toBe(201);

      const change = await asOwner('PATCH', `/v1/variants/${variant.json.variantId}`, {
        sellingPriceCents: 2250,
        costPriceCents: 1200,
        name: '500 ml',
      });
      expect(change.status).toBe(204);

      const detail = await asOwner('GET', `/v1/products/${made.productId}`);
      expect(detail.json.variants).toHaveLength(2);
      const edited = detail.json.variants.find((v: any) => v.id === variant.json.variantId);
      expect(edited).toMatchObject({
        name: '500 ml',
        sellingPriceCents: 2250,
        costPriceCents: 1200,
        isDefault: false,
      });
      expect(edited.vat.amountCents).toBe(293); // 2250 incl. @15% = 293.48 -> 293

      const audit = await service
        .from('audit_log')
        .select('metadata')
        .eq('entity_id', variant.json.variantId)
        .eq('action', 'variant.updated')
        .single();
      expect(audit.data?.metadata).toMatchObject({
        price_from: 2000,
        price_to: 2250,
        cost_from: 1100,
        cost_to: 1200,
      });
    });

    it('rejects an SKU already used elsewhere and unknown variants', async () => {
      const a = await makeProduct({ sku: unique('TAKEN').toUpperCase() });
      const b = await makeProduct();
      const taken = (await asOwner('GET', `/v1/products/${a.productId}`)).json.variants[0].sku;
      const clash = await asOwner('PATCH', `/v1/variants/${b.variantId}`, {
        sku: taken.toLowerCase(),
      });
      expect(clash.status).toBe(409);
      expect(clash.json.error.message).toMatch(/SKU is already used/);
      expect(
        (await asOwner('PATCH', '/v1/variants/00000000-0000-4000-8000-000000000000', { name: 'x' }))
          .status,
      ).toBe(404);
    });

    it('deactivates a variant without deleting it', async () => {
      const made = await makeProduct();
      await asOwner('PATCH', `/v1/variants/${made.variantId}`, { isActive: false });
      const detail = await asOwner('GET', `/v1/products/${made.productId}`);
      expect(detail.json.variants[0]).toMatchObject({ isActive: false, isDefault: true });
    });
  });

  describe('barcodes', () => {
    it('can be added and removed, and each code belongs to one item', async () => {
      const a = await makeProduct();
      const b = await makeProduct();
      const code = `7400${String(++seq).padStart(9, '0')}`;

      const added = await asOwner('POST', `/v1/variants/${a.variantId}/barcodes`, { code });
      expect(added.status).toBe(201);
      const clash = await asOwner('POST', `/v1/variants/${b.variantId}/barcodes`, { code });
      expect(clash.status).toBe(409);
      expect(clash.json.error.message).toMatch(/barcode is already assigned/);

      const removed = await asOwner('DELETE', `/v1/barcodes/${added.json.id}`);
      expect(removed.status).toBe(204);
      expect((await asOwner('POST', `/v1/variants/${b.variantId}/barcodes`, { code })).status).toBe(
        201,
      );
      expect((await asOwner('DELETE', `/v1/barcodes/${added.json.id}`)).status).toBe(404);
    });

    it('are limited to 20 per variant', async () => {
      const made = await makeProduct();
      const base = `7500${String(++seq).padStart(4, '0')}`;
      for (let i = 0; i < 20; i += 1) {
        const res = await asOwner('POST', `/v1/variants/${made.variantId}/barcodes`, {
          code: `${base}${String(i).padStart(4, '0')}`,
        });
        expect(res.status).toBe(201);
      }
      const over = await asOwner('POST', `/v1/variants/${made.variantId}/barcodes`, {
        code: `${base}9999`,
      });
      expect(over.status).toBe(409);
    });
  });

  describe('lookup by scanned code', () => {
    it('resolves a barcode or an SKU (any letter case) to one variant', async () => {
      const made = await makeProduct({
        name: 'Scanned item',
        sku: 'SCAN-1',
        barcodes: ['6001111000019'],
        sellingPriceCents: 11_500,
      });
      const byBarcode = await asOwner('GET', '/v1/variants/lookup?code=6001111000019');
      expect(byBarcode.status).toBe(200);
      expect(byBarcode.json.variant).toMatchObject({ id: made.variantId, sku: 'SCAN-1' });
      expect(byBarcode.json.variant.vat.amountCents).toBe(1500);
      expect(byBarcode.json.product).toMatchObject({
        id: made.productId,
        name: 'Scanned item',
        isActive: true,
      });

      const bySku = await asOwner('GET', '/v1/variants/lookup?code=scan-1');
      expect(bySku.json.variant.id).toBe(made.variantId);
    });

    it('answers 404 for unknown codes, and never reveals another businessâ€™s items', async () => {
      await makeProduct({ sku: 'ONLY-A', barcodes: ['6002222000018'] });
      expect((await asOwner('GET', '/v1/variants/lookup?code=0000000000000')).status).toBe(404);
      expect((await asRival('GET', '/v1/variants/lookup?code=6002222000018')).status).toBe(404);
      expect((await asRival('GET', '/v1/variants/lookup?code=only-a')).status).toBe(404);
      expect((await asOwner('GET', '/v1/variants/lookup')).status).toBe(400);
    });

    it('treats wildcard characters in a code literally', async () => {
      await makeProduct({ sku: 'WILD-1' });
      expect(
        (await asOwner('GET', `/v1/variants/lookup?code=${encodeURIComponent('WILD%')}`)).status,
      ).toBe(404);
      expect(
        (await asOwner('GET', `/v1/variants/lookup?code=${encodeURIComponent('WILD_1')}`)).status,
      ).toBe(404);
    });
  });

  describe('tenant isolation', () => {
    it("blocks every way of reaching another business's catalogue by id", async () => {
      const mine = await makeProduct({ barcodes: [`7600${String(++seq).padStart(9, '0')}`] });
      const detail = (await asOwner('GET', `/v1/products/${mine.productId}`)).json;
      const barcodeId = detail.variants[0].barcodes[0].id;

      expect((await asRival('GET', `/v1/products/${mine.productId}`)).status).toBe(404);
      expect(
        (await asRival('PATCH', `/v1/products/${mine.productId}`, { name: 'Hijacked' })).status,
      ).toBe(404);
      expect(
        (
          await asRival('POST', `/v1/products/${mine.productId}/variants`, {
            sku: unique('X').toUpperCase(),
            sellingPriceCents: 1,
          })
        ).status,
      ).toBe(404);
      expect(
        (await asRival('PATCH', `/v1/variants/${mine.variantId}`, { sellingPriceCents: 1 })).status,
      ).toBe(404);
      expect(
        (
          await asRival('POST', `/v1/variants/${mine.variantId}/barcodes`, {
            code: '7999000000011',
          })
        ).status,
      ).toBe(404);
      expect((await asRival('DELETE', `/v1/barcodes/${barcodeId}`)).status).toBe(404);

      // The rival's own header cannot be used to act in business A.
      const crossHeader = await call('GET', `/v1/products/${mine.productId}`, {
        token: rival.token,
        business: businessA,
      });
      expect(crossHeader.status).toBe(403);

      const after = (await asOwner('GET', `/v1/products/${mine.productId}`)).json;
      expect(after.name).toBe(detail.name);
      expect(after.variants[0].sellingPriceCents).toBe(detail.variants[0].sellingPriceCents);
      expect(after.variants[0].barcodes).toHaveLength(1);
    });

    it('answers 401 without a token and 400 without a business', async () => {
      expect((await call('GET', '/v1/products')).status).toBe(401);
      expect((await call('GET', '/v1/products', { token: owner.token })).status).toBe(400);
    });
  });

  describe('audit trail', () => {
    it('records catalogue changes without leaking secrets', async () => {
      const { data } = await service
        .from('audit_log')
        .select('action, metadata')
        .eq('business_id', businessA);
      const actions = new Set((data as Array<{ action: string }>).map((a) => a.action));
      for (const expected of [
        'product.created',
        'product.updated',
        'variant.created',
        'variant.updated',
        'category.created',
        'category.updated',
        'category.status_changed',
        'barcode.added',
        'barcode.removed',
        'tax_rate.set',
        'tax_category.created',
      ]) {
        expect(actions.has(expected), expected).toBe(true);
      }
      expect(JSON.stringify(data)).not.toMatch(/token|password|secret/i);
    });
  });
});
