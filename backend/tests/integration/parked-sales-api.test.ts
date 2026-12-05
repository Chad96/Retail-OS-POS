import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  clientFor,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Phase 4b: parked sales, receipt headers and sales-history filters. */
describe('parked sales, receipts and history', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;

  let owner: TestUser;
  let cashier: TestUser;
  let rival: TestUser; // owner of another business
  let limited: TestUser; // manager who can only use the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string;
  let roles: Record<string, string>;
  let taxStandard: string;
  let seq = 0;

  async function call(
    method: Method,
    url: string,
    o: { token?: string; business?: string; body?: unknown } = {},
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

  const asOwner = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: owner.token, business: businessA, body });
  const asCashier = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: cashier.token, business: businessA, body });
  const asRival = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: rival.token, business: businessB, body });
  const asLimited = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: limited.token, business: businessA, body });

  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  const key = () => `sale_${seq++}_${Math.random().toString(36).slice(2)}_${Date.now()}`;

  /** Creates an item priced `price` cents (VAT included) and returns its variant id. */
  async function makeVariant(price = 1000, name = unique('Item')) {
    const res = await asOwner('POST', '/v1/products', {
      name,
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: price,
      costPriceCents: 400,
      trackStock: true,
    });
    expect(res.status, res.text).toBe(201);
    return res.json.variantId as string;
  }

  const productOf = async (variantId: string) =>
    (await asOwner('GET', '/v1/products?pageSize=100')).json.items.find(
      (p: any) => p.defaultVariant.id === variantId,
    );

  const park = (
    as: typeof asOwner,
    items: unknown[],
    extra: Record<string, unknown> = {},
    branchId = mainA,
  ) => as('POST', '/v1/parked-sales', { branchId, items, ...extra });

  const sell = (as: typeof asOwner, variantId: string, cents: number, branchId = mainA) =>
    as('POST', '/v1/sales', {
      branchId,
      idempotencyKey: key(),
      items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'card', amountCents: cents, reference: 'AUTH-1' }],
    });

  async function join(
    user: TestUser,
    role: string,
    allBranches: boolean,
    branchIds: string[] = [],
  ) {
    const invite = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: { email: user.email, roleId: roles[role], allBranches, branchIds },
    });
    expect(invite.status, invite.text).toBe(201);
    const accept = await call('POST', '/v1/invitations/accept', {
      token: user.token,
      body: { token: invite.json.token },
    });
    expect(accept.status).toBe(200);
  }

  beforeAll(async () => {
    local = getLocalSupabase();
    app = await buildTestApp(local);
    [owner, cashier, rival, limited] = await Promise.all([
      createTestUser(local, 'ps-owner'),
      createTestUser(local, 'ps-cashier'),
      createTestUser(local, 'ps-rival'),
      createTestUser(local, 'ps-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: {
        name: 'Parked Goods Co',
        vatNumber: '4123456789',
        branchName: 'Main',
        branchCode: 'MAIN',
      },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Parked Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    shopA = (await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' })).json.id;
    mainA = (await asOwner('GET', '/v1/branches')).json.find((x: any) => x.code === 'MAIN').id;
    const address = await asOwner('PATCH', `/v1/branches/${mainA}`, {
      address: '12 Long Street, Cape Town',
      phone: '021 555 0100',
    });
    expect(address.status, address.text).toBeLessThan(300);

    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(cashier, 'cashier', true);
    await join(limited, 'manager', false, [shopA]);

    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('the receipt header', () => {
    it('carries the business, VAT number and branch details for the top of a tax invoice', async () => {
      const v = await makeVariant(2300);
      const made = await sell(asOwner, v, 2300);
      expect(made.status, made.text).toBe(201);
      const detail = await asOwner('GET', `/v1/sales/${made.json.saleId}`);
      expect(detail.json.receipt).toEqual({
        businessName: 'Parked Goods Co',
        vatNumber: '4123456789',
        branchAddress: '12 Long Street, Cape Town',
        branchPhone: '021 555 0100',
        timezone: 'Africa/Johannesburg',
      });
    });

    it('shows no address for a branch that has none, rather than failing', async () => {
      const v = await makeVariant(1000);
      const made = await sell(asOwner, v, 1000, shopA);
      expect(made.status, made.text).toBe(201);
      const detail = await asOwner('GET', `/v1/sales/${made.json.saleId}`);
      expect(detail.json.receipt).toMatchObject({
        businessName: 'Parked Goods Co',
        branchAddress: null,
        branchPhone: null,
      });
    });
  });

  describe('filtering the sales history', () => {
    it("finds sales by the day they happened, in the shop's own time zone", async () => {
      const v = await makeVariant(1000);
      const made = await sell(asOwner, v, 1000);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
        new Date(),
      );
      const yesterday = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Johannesburg',
      }).format(new Date(Date.now() - 24 * 60 * 60 * 1000));

      const todays = await asOwner('GET', `/v1/sales?branchId=${mainA}&from=${today}&to=${today}`);
      expect(todays.status, todays.text).toBe(200);
      expect(todays.json.items.map((s: any) => s.id)).toContain(made.json.saleId);

      const past = await asOwner(
        'GET',
        `/v1/sales?branchId=${mainA}&from=${yesterday}&to=${yesterday}`,
      );
      expect(past.json.items.map((s: any) => s.id)).not.toContain(made.json.saleId);
    });

    it('finds sales by the person who rang them up', async () => {
      const v = await makeVariant(1000);
      const mine = await sell(asOwner, v, 1000);
      const theirs = await sell(asCashier, v, 1000);
      const res = await asOwner('GET', `/v1/sales?branchId=${mainA}&cashierId=${cashier.id}`);
      const ids = res.json.items.map((s: any) => s.id);
      expect(ids).toContain(theirs.json.saleId);
      expect(ids).not.toContain(mine.json.saleId);
    });

    it('rejects a backwards range and a date that is not a date', async () => {
      const backwards = await asOwner(
        'GET',
        `/v1/sales?branchId=${mainA}&from=2026-12-05&to=2026-12-01`,
      );
      expect(backwards.status).toBe(400);
      const junk = await asOwner('GET', `/v1/sales?branchId=${mainA}&from=2026-13-45`);
      expect(junk.status).toBe(400);
      const words = await asOwner('GET', `/v1/sales?branchId=${mainA}&from=yesterday`);
      expect(words.status).toBe(400);
    });
  });

  describe('parking a sale', () => {
    it('saves the basket without charging, using an invoice number or moving stock', async () => {
      const v = await makeVariant(2500, 'Parkable Loaf');
      const before = (await asOwner('GET', `/v1/sales?branchId=${mainA}`)).json.total;

      const res = await park(asOwner, [{ variantId: v, quantity: 3 }], {
        label: 'Lady in the blue coat',
      });
      expect(res.status, res.text).toBe(201);
      expect(res.json).toMatchObject({
        branchId: mainA,
        label: 'Lady in the blue coat',
        itemCount: 1,
      });
      expect(res.json.summary).toContain('3 x Parkable Loaf');
      expect(res.json.parkedByName).toBeTruthy();

      const list = await asOwner('GET', `/v1/parked-sales?branchId=${mainA}`);
      expect(list.status).toBe(200);
      expect(list.json.items.map((p: any) => p.id)).toContain(res.json.id);
      // Not a sale: nothing was recorded.
      expect((await asOwner('GET', `/v1/sales?branchId=${mainA}`)).json.total).toBe(before);
    });

    it('does not accept prices, totals or unknown fields', async () => {
      const v = await makeVariant(1000);
      const priced = await park(asOwner, [{ variantId: v, quantity: 1, unitPriceCents: 1 }]);
      expect(priced.status).toBe(400);
      const total = await park(asOwner, [{ variantId: v, quantity: 1 }], { totalCents: 5 });
      expect(total.status).toBe(400);
      const empty = await park(asOwner, []);
      expect(empty.status).toBe(400);
      const twice = await park(asOwner, [
        { variantId: v, quantity: 1 },
        { variantId: v, quantity: 2 },
      ]);
      expect(twice.status).toBe(400);
    });

    it('refuses items that do not exist, belong to another business or are switched off', async () => {
      const ghost = await park(asOwner, [
        { variantId: '00000000-0000-0000-0000-000000000000', quantity: 1 },
      ]);
      expect(ghost.status).toBe(400);

      const archived = await makeVariant(1000);
      await asOwner('PATCH', `/v1/products/${(await productOf(archived)).id}`, { isActive: false });
      const res = await park(asOwner, [{ variantId: archived, quantity: 1 }]);
      expect(res.status).toBe(400);
    });

    it('lets only owners and managers park a discount, as with a real sale', async () => {
      const v = await makeVariant(1000);
      const items = [{ variantId: v, quantity: 1, discount: { type: 'percent', value: 10 } }];
      expect((await park(asCashier, items)).status).toBe(403);
      expect(
        (
          await park(asCashier, [{ variantId: v, quantity: 1 }], {
            discount: { type: 'amount', value: 100 },
          })
        ).status,
      ).toBe(403);
      expect((await park(asOwner, items)).status).toBe(201);
    });
  });

  describe('resuming a parked sale', () => {
    it("hands it back at TODAY's price, and takes it off the list", async () => {
      const v = await makeVariant(2000, 'Moving Price');
      const parked = await park(asCashier, [{ variantId: v, quantity: 2 }]);
      expect(parked.status, parked.text).toBe(201);

      // The price changes while it is parked.
      const patched = await asOwner('PATCH', `/v1/variants/${v}`, { sellingPriceCents: 2600 });
      expect(patched.status, patched.text).toBeLessThan(300);

      // A different till, a different person, same branch.
      const resumed = await asOwner('POST', `/v1/parked-sales/${parked.json.id}/resume`);
      expect(resumed.status, resumed.text).toBe(200);
      expect(resumed.json.lines).toHaveLength(1);
      expect(resumed.json.lines[0]).toMatchObject({
        variantId: v,
        quantity: 2,
        product: { unitPriceCents: 2600, rateBps: 1500, tracksStock: true },
      });
      expect(resumed.json.lines[0].product.name).toContain('Moving Price');

      const list = await asOwner('GET', `/v1/parked-sales?branchId=${mainA}`);
      expect(list.json.items.map((p: any) => p.id)).not.toContain(parked.json.id);
    });

    it('brings back the discount that was parked with it', async () => {
      const v = await makeVariant(1000);
      const parked = await park(asOwner, [{ variantId: v, quantity: 1 }], {
        discount: { type: 'percent', value: 5, reason: 'Regular' },
      });
      const resumed = await asOwner('POST', `/v1/parked-sales/${parked.json.id}/resume`);
      expect(resumed.json.discount).toMatchObject({ type: 'percent', value: 5, reason: 'Regular' });
    });

    it('says so when an item can no longer be sold, instead of dropping it silently', async () => {
      const v = await makeVariant(1000);
      const parked = await park(asOwner, [{ variantId: v, quantity: 1 }]);
      await asOwner('PATCH', `/v1/products/${(await productOf(v)).id}`, { isActive: false });
      const resumed = await asOwner('POST', `/v1/parked-sales/${parked.json.id}/resume`);
      expect(resumed.status, resumed.text).toBe(200);
      expect(resumed.json.lines).toEqual([{ variantId: v, quantity: 1, product: null }]);
    });

    it('can be picked up only once, even by two tills at the same moment', async () => {
      const v = await makeVariant(1000);
      const parked = await park(asOwner, [{ variantId: v, quantity: 1 }]);
      const results = await Promise.all([
        asOwner('POST', `/v1/parked-sales/${parked.json.id}/resume`),
        asCashier('POST', `/v1/parked-sales/${parked.json.id}/resume`),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
      expect((await asOwner('POST', `/v1/parked-sales/${parked.json.id}/resume`)).status).toBe(404);
    });
  });

  describe('discarding a parked sale', () => {
    it('removes it for good', async () => {
      const v = await makeVariant(1000);
      const parked = await park(asOwner, [{ variantId: v, quantity: 1 }]);
      const gone = await asCashier('DELETE', `/v1/parked-sales/${parked.json.id}`);
      expect(gone.status).toBe(204);
      const list = await asOwner('GET', `/v1/parked-sales?branchId=${mainA}`);
      expect(list.json.items.map((p: any) => p.id)).not.toContain(parked.json.id);
      expect((await asOwner('DELETE', `/v1/parked-sales/${parked.json.id}`)).status).toBe(404);
    });
  });

  describe('the audit trail', () => {
    it('records parking, resuming and discarding', async () => {
      const v = await makeVariant(1000);
      const a = await park(asOwner, [{ variantId: v, quantity: 1 }]);
      const b = await park(asOwner, [{ variantId: v, quantity: 1 }]);
      await asOwner('POST', `/v1/parked-sales/${a.json.id}/resume`);
      await asOwner('DELETE', `/v1/parked-sales/${b.json.id}`);

      const { data, error } = await serviceClient(local)
        .from('audit_log')
        .select('action, entity_id')
        .eq('business_id', businessA)
        .in('entity_id', [a.json.id, b.json.id]);
      expect(error).toBeNull();
      const seen = (data ?? []).map((r: any) => `${r.action}:${r.entity_id}`).sort();
      expect(seen).toEqual(
        [
          `sale.parked:${a.json.id}`,
          `sale.resumed:${a.json.id}`,
          `sale.parked:${b.json.id}`,
          `sale.park_discarded:${b.json.id}`,
        ].sort(),
      );
    });
  });

  describe('who may see what', () => {
    it('keeps a branch the caller cannot use out of reach, and never crosses businesses', async () => {
      const v = await makeVariant(1000);
      const parked = await park(asOwner, [{ variantId: v, quantity: 1 }]);

      // A manager limited to the second branch cannot see, park at, resume or discard it.
      expect((await asLimited('GET', `/v1/parked-sales?branchId=${mainA}`)).status).toBe(404);
      expect((await park(asLimited, [{ variantId: v, quantity: 1 }])).status).toBe(404);
      expect((await asLimited('POST', `/v1/parked-sales/${parked.json.id}/resume`)).status).toBe(
        404,
      );
      expect((await asLimited('DELETE', `/v1/parked-sales/${parked.json.id}`)).status).toBe(404);

      // Another business sees nothing of it, however it asks.
      expect((await asRival('GET', `/v1/parked-sales?branchId=${mainA}`)).status).toBe(404);
      expect((await asRival('POST', `/v1/parked-sales/${parked.json.id}/resume`)).status).toBe(404);
      expect((await asRival('DELETE', `/v1/parked-sales/${parked.json.id}`)).status).toBe(404);
      const forged = await call('GET', `/v1/parked-sales?branchId=${mainA}`, {
        token: rival.token,
        business: businessA,
      });
      expect(forged.status).toBeGreaterThanOrEqual(400);

      // Still there for the people who may use it.
      const list = await asCashier('GET', `/v1/parked-sales?branchId=${mainA}`);
      expect(list.json.items.map((p: any) => p.id)).toContain(parked.json.id);
    });

    it('requires a token', async () => {
      const res = await call('GET', `/v1/parked-sales?branchId=${mainA}`);
      expect(res.status).toBe(401);
    });

    it('is closed to a browser writing straight to the table', async () => {
      // Writes are never granted to `authenticated`; only reads through Row Level Security.
      const insert = await clientFor(local, owner.token)
        .from('parked_sales')
        .insert({
          business_id: businessA,
          branch_id: mainA,
          parked_by: owner.id,
          cart: { items: [] },
          item_count: 1,
          summary: 'sneaky',
        });
      expect(insert.error).not.toBeNull();
    });
  });
});
