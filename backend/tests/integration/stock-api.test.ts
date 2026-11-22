import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

type Method = 'GET' | 'POST' | 'PUT';

describe('stock API', () => {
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
  let mainB: string;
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

  async function makeVariant(
    options: { cost?: number; trackStock?: boolean; business?: 'A' | 'B' } = {},
  ) {
    const send = options.business === 'B' ? asRival : asOwner;
    const tax =
      options.business === 'B'
        ? (await asRival('GET', '/v1/tax-categories')).json.find(
            (t: any) => t.treatment === 'standard',
          ).id
        : taxStandard;
    const res = await send('POST', '/v1/products', {
      name: unique('Stock item'),
      taxCategoryId: tax,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: 2000,
      costPriceCents: options.cost ?? 500,
      trackStock: options.trackStock ?? true,
    });
    expect(res.status, res.text).toBe(201);
    return { variantId: res.json.variantId as string, productId: res.json.productId as string };
  }

  const adjust = (
    variantId: string,
    quantity: number,
    reason: string,
    extra = {},
    branch = mainA,
  ) =>
    asOwner('POST', '/v1/stock/adjustments', {
      branchId: branch,
      variantId,
      quantity,
      reason,
      ...extra,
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
      createTestUser(local, 'sk-owner'),
      createTestUser(local, 'sk-cashier'),
      createTestUser(local, 'sk-rival'),
      createTestUser(local, 'sk-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Stock API Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Stock Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    const second = await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' });
    expect(second.status, second.text).toBe(201);
    shopA = second.json.id;
    mainA = (await asOwner('GET', '/v1/branches')).json.find((x: any) => x.code === 'MAIN').id;
    mainB = (await asRival('GET', '/v1/branches')).json[0].id;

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

  describe('adjusting stock', () => {
    it('records stock in and out, returning the new level', async () => {
      const { variantId } = await makeVariant();
      const opening = await adjust(variantId, 12, 'opening_balance');
      expect(opening.status, opening.text).toBe(201);
      expect(opening.json.quantityAfter).toBe(12);

      const out = await adjust(variantId, -2.5, 'damaged', { note: 'Dropped crate' });
      expect(out.status).toBe(201);
      expect(out.json.quantityAfter).toBe(9.5);
    });

    it('refuses impossible or invalid adjustments with clear errors', async () => {
      const { variantId } = await makeVariant();
      await adjust(variantId, 3, 'stock_in');

      const tooMuch = await adjust(variantId, -4, 'lost');
      expect(tooMuch.status).toBe(409);
      expect(tooMuch.json.error.message).toContain('Only 3 in stock');

      expect((await adjust(variantId, 1, 'sold')).status).toBe(400);
      expect((await adjust(variantId, 0, 'stock_in')).status).toBe(400);
      expect((await adjust(variantId, 1.2345, 'stock_in')).status).toBe(400);
      expect((await adjust(variantId, 1e12, 'stock_in')).status).toBe(400);
      expect((await adjust(variantId, -1, 'stock_in')).status).toBe(400); // wrong direction
      expect((await adjust(variantId, 2, 'correction')).status).toBe(400); // needs a note
      expect(
        (
          await asOwner('POST', '/v1/stock/adjustments', {
            branchId: mainA,
            variantId,
            quantity: 1,
            reason: 'stock_in',
            sneaky: true,
          })
        ).status,
      ).toBe(400);
    });

    it('refuses untracked products', async () => {
      const { variantId } = await makeVariant({ trackStock: false });
      const res = await adjust(variantId, 1, 'stock_in');
      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain('not tracked');
    });

    it('keeps the level correct when many people adjust at once', async () => {
      const { variantId } = await makeVariant();
      await adjust(variantId, 5, 'stock_in');
      const results = await Promise.all(
        Array.from({ length: 10 }, () => adjust(variantId, -1, 'damaged')),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(5);
      expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    });
  });

  describe('reading stock', () => {
    it('lists tracked items with level, low flag and value, and filters them', async () => {
      const { variantId } = await makeVariant({ cost: 1000 });
      await adjust(variantId, 3, 'opening_balance');
      const set = await asOwner('PUT', '/v1/stock/reorder-level', {
        branchId: mainA,
        variantId,
        reorderLevel: 5,
      });
      expect(set.status).toBe(204);

      const all = await asOwner('GET', `/v1/stock?branchId=${mainA}&pageSize=100`);
      const item = all.json.items.find((i: any) => i.variantId === variantId);
      expect(item).toMatchObject({
        quantity: 3,
        reorderLevel: 5,
        isLow: true,
        costPriceCents: 1000,
        valueCents: 3000,
      });

      const low = await asOwner('GET', `/v1/stock?branchId=${mainA}&status=low&pageSize=100`);
      expect(low.json.items.map((i: any) => i.variantId)).toContain(variantId);
      expect(low.json.items.every((i: any) => i.isLow)).toBe(true);

      const clear = await asOwner('PUT', '/v1/stock/reorder-level', {
        branchId: mainA,
        variantId,
        reorderLevel: null,
      });
      expect(clear.status).toBe(204);
    });

    it('shows a cashier levels but never cost or value', async () => {
      const { variantId } = await makeVariant({ cost: 1234 });
      await adjust(variantId, 2, 'stock_in');

      const res = await asCashier('GET', `/v1/stock?branchId=${mainA}&pageSize=100`);
      expect(res.status).toBe(200);
      const item = res.json.items.find((i: any) => i.variantId === variantId);
      expect(item.quantity).toBe(2);
      expect(item.costPriceCents).toBeNull();
      expect(item.valueCents).toBeNull();
      expect(res.text).not.toContain('1234');

      const summary = await asCashier('GET', `/v1/stock/summary?branchId=${mainA}`);
      expect(summary.status).toBe(200);
      expect(summary.json.valueCents).toBeNull();
    });

    it('summarises a branch for the owner, including value', async () => {
      const { variantId } = await makeVariant({ cost: 1000 });
      await adjust(variantId, 4, 'stock_in');
      const res = await asOwner('GET', `/v1/stock/summary?branchId=${mainA}`);
      expect(res.status).toBe(200);
      expect(res.json.itemCount).toBeGreaterThan(0);
      expect(res.json.valueCents).toBeGreaterThanOrEqual(4000);
    });

    it('keeps each branch separate', async () => {
      const { variantId } = await makeVariant();
      await adjust(variantId, 7, 'stock_in', {}, mainA);
      const other = await asOwner('GET', `/v1/stock?branchId=${shopA}&pageSize=100`);
      const item = other.json.items.find((i: any) => i.variantId === variantId);
      expect(item.quantity).toBe(0);
    });

    it('pages and reports the exact total', async () => {
      const first = await asOwner('GET', `/v1/stock?branchId=${mainA}&pageSize=1`);
      expect(first.json.items).toHaveLength(1);
      expect(first.json.total).toBeGreaterThan(1);
      const past = await asOwner('GET', `/v1/stock?branchId=${mainA}&pageSize=1&page=99999`);
      expect(past.json.items).toEqual([]);
      expect(past.json.total).toBe(first.json.total);
    });

    it('rejects bad queries', async () => {
      expect((await asOwner('GET', '/v1/stock')).status).toBe(400);
      expect((await asOwner('GET', '/v1/stock?branchId=nope')).status).toBe(400);
      expect((await asOwner('GET', `/v1/stock?branchId=${mainA}&status=weird`)).status).toBe(400);
      expect((await asOwner('GET', `/v1/stock?branchId=${mainA}&extra=1`)).status).toBe(400);
    });
  });

  describe('movement history and reversals', () => {
    it('lists movements newest first, with who and why', async () => {
      const { variantId } = await makeVariant();
      await adjust(variantId, 5, 'stock_in', { note: 'Delivery' });
      await adjust(variantId, -1, 'expired');

      const res = await asOwner(
        'GET',
        `/v1/stock/movements?branchId=${mainA}&variantId=${variantId}`,
      );
      expect(res.status).toBe(200);
      expect(res.json.total).toBe(2);
      expect(res.json.items.map((m: any) => m.reason)).toEqual(['expired', 'stock_in']);
      expect(res.json.items[1]).toMatchObject({
        quantityDelta: 5,
        quantityAfter: 5,
        note: 'Delivery',
        reversed: false,
      });
      expect(res.json.items[1].productName).toBeTruthy();
    });

    it('returns an empty page, with the real total, when asked past the end', async () => {
      const { variantId } = await makeVariant();
      await adjust(variantId, 5, 'stock_in');
      const first = await asOwner(
        'GET',
        `/v1/stock/movements?branchId=${mainA}&variantId=${variantId}`,
      );
      const past = await asOwner(
        'GET',
        `/v1/stock/movements?branchId=${mainA}&variantId=${variantId}&page=99999`,
      );
      expect(past.status).toBe(200);
      expect(past.json.items).toEqual([]);
      expect(past.json.total).toBe(first.json.total);
    });

    it('reverses a movement once and keeps the original visible', async () => {
      const { variantId } = await makeVariant();
      const added = await adjust(variantId, 6, 'stock_in');
      const id = added.json.movementId;

      const reversed = await asOwner('POST', `/v1/stock/movements/${id}/reverse`, {
        note: 'Entered twice',
      });
      expect(reversed.status, reversed.text).toBe(201);
      expect(reversed.json.quantityAfter).toBe(0);

      const again = await asOwner('POST', `/v1/stock/movements/${id}/reverse`, {});
      expect(again.status).toBe(409);

      const history = await asOwner(
        'GET',
        `/v1/stock/movements?branchId=${mainA}&variantId=${variantId}`,
      );
      const original = history.json.items.find((m: any) => m.id === id);
      expect(original.reversed).toBe(true);
      expect(history.json.items[0]).toMatchObject({ reason: 'reversal', reversesMovementId: id });
    });

    it('works without a request body', async () => {
      const { variantId } = await makeVariant();
      const added = await adjust(variantId, 1, 'stock_in');
      const res = await call('POST', `/v1/stock/movements/${added.json.movementId}/reverse`, {
        token: owner.token,
        business: businessA,
      });
      expect(res.status, res.text).toBe(201);
    });
  });

  describe('access control', () => {
    it('lets a cashier read but not change anything', async () => {
      const { variantId } = await makeVariant();
      const added = await adjust(variantId, 3, 'stock_in');

      expect(
        (
          await asCashier('POST', '/v1/stock/adjustments', {
            branchId: mainA,
            variantId,
            quantity: 1,
            reason: 'stock_in',
          })
        ).status,
      ).toBe(403);
      expect(
        (await asCashier('POST', `/v1/stock/movements/${added.json.movementId}/reverse`, {}))
          .status,
      ).toBe(403);
      expect(
        (
          await asCashier('PUT', '/v1/stock/reorder-level', {
            branchId: mainA,
            variantId,
            reorderLevel: 1,
          })
        ).status,
      ).toBe(403);
      expect((await asCashier('GET', `/v1/stock/movements?branchId=${mainA}`)).status).toBe(200);
    });

    it('hides a branch the person cannot use, as if it did not exist', async () => {
      const { variantId } = await makeVariant();
      await adjust(variantId, 3, 'stock_in');

      expect((await asLimited('GET', `/v1/stock?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/stock/summary?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/stock/movements?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/stock?branchId=${shopA}`)).status).toBe(200);

      const write = await asLimited('POST', '/v1/stock/adjustments', {
        branchId: mainA,
        variantId,
        quantity: 1,
        reason: 'stock_in',
      });
      expect(write.status).toBe(403);
      const allowed = await asLimited('POST', '/v1/stock/adjustments', {
        branchId: shopA,
        variantId,
        quantity: 1,
        reason: 'stock_in',
      });
      expect(allowed.status, allowed.text).toBe(201);
    });

    it('never crosses businesses', async () => {
      const mine = await makeVariant();
      const theirs = await makeVariant({ business: 'B' });
      await adjust(mine.variantId, 4, 'stock_in');
      const theirMove = await asRival('POST', '/v1/stock/adjustments', {
        branchId: mainB,
        variantId: theirs.variantId,
        quantity: 9,
        reason: 'stock_in',
      });
      expect(theirMove.status, theirMove.text).toBe(201);

      // The rival cannot see or use A's branch, items or movements.
      expect((await asRival('GET', `/v1/stock?branchId=${mainA}`)).status).toBe(404);
      expect((await asRival('GET', `/v1/stock/movements?branchId=${mainA}`)).status).toBe(404);
      const poke = await asRival('POST', '/v1/stock/adjustments', {
        branchId: mainB,
        variantId: mine.variantId,
        quantity: 1,
        reason: 'stock_in',
      });
      expect(poke.status).toBe(404);
      expect(
        (
          await asRival('POST', '/v1/stock/adjustments', {
            branchId: mainA,
            variantId: theirs.variantId,
            quantity: 1,
            reason: 'stock_in',
          })
        ).status,
      ).toBe(404);

      // A's header with the rival's token is refused outright.
      const header = await call('GET', `/v1/stock?branchId=${mainA}`, {
        token: rival.token,
        business: businessA,
      });
      expect(header.status).toBe(403);

      // The rival's movement cannot be reversed from A.
      const reverse = await asOwner(
        'POST',
        `/v1/stock/movements/${theirMove.json.movementId}/reverse`,
        {},
      );
      expect(reverse.status).toBe(404);
    });

    it('requires a token', async () => {
      const res = await call('GET', `/v1/stock?branchId=${mainA}`, { business: businessA });
      expect(res.status).toBe(401);
    });
  });
});
