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

describe('transfers and stocktakes API', () => {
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
  let depotA: string;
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
    options: { stock?: number; branch?: string; trackStock?: boolean; categoryId?: string } = {},
  ) {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('T').toUpperCase(),
      sellingPriceCents: 2000,
      costPriceCents: 500,
      trackStock: options.trackStock ?? true,
      ...(options.categoryId ? { categoryId: options.categoryId } : {}),
    });
    expect(res.status, res.text).toBe(201);
    const variantId = res.json.variantId as string;
    if (options.stock) {
      const add = await asOwner('POST', '/v1/stock/adjustments', {
        branchId: options.branch ?? mainA,
        variantId,
        quantity: options.stock,
        reason: 'stock_in',
      });
      expect(add.status, add.text).toBe(201);
    }
    return variantId;
  }

  const levelOf = async (variantId: string, branchId: string) => {
    const res = await asOwner('GET', `/v1/stock?branchId=${branchId}&pageSize=100`);
    return res.json.items.find((i: any) => i.variantId === variantId)?.quantity as number;
  };

  const sendTransfer = (
    items: Array<{ variantId: string; quantity: number }>,
    extra: Record<string, unknown> = {},
  ) =>
    asOwner('POST', '/v1/transfers', {
      fromBranchId: mainA,
      toBranchId: shopA,
      items,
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
      createTestUser(local, 'tx-owner'),
      createTestUser(local, 'tx-cashier'),
      createTestUser(local, 'tx-rival'),
      createTestUser(local, 'tx-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Transfers API Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Transfers Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    shopA = (await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' })).json.id;
    depotA = (await asOwner('POST', '/v1/branches', { name: 'Depot', code: 'DEP' })).json.id;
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

  describe('transfers', () => {
    it('sends stock, shows it in transit, and adds it to the destination when received', async () => {
      const v = await makeVariant({ stock: 10 });
      const sent = await sendTransfer([{ variantId: v, quantity: 4 }], { note: 'Weekly restock' });
      expect(sent.status, sent.text).toBe(201);
      const id = sent.json.id as string;

      expect(await levelOf(v, mainA)).toBe(6);
      expect(await levelOf(v, shopA)).toBe(0);

      const detail = await asOwner('GET', `/v1/transfers/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.json).toMatchObject({
        id,
        status: 'in_transit',
        note: 'Weekly restock',
        from: { id: mainA, name: 'Main' },
        to: { id: shopA, name: 'Shop two' },
        itemCount: 1,
        receivedAt: null,
      });
      expect(detail.json.items[0]).toMatchObject({
        variantId: v,
        quantitySent: 4,
        quantityReceived: null,
      });
      expect(detail.json.createdByName).toBeTruthy();

      const received = await asOwner('POST', `/v1/transfers/${id}/receive`, {});
      expect(received.status, received.text).toBe(200);
      expect(received.json).toEqual({ shortItems: 0 });
      expect(await levelOf(v, mainA)).toBe(6);
      expect(await levelOf(v, shopA)).toBe(4);

      const after = await asOwner('GET', `/v1/transfers/${id}`);
      expect(after.json.status).toBe('received');
      expect(after.json.items[0].quantityReceived).toBe(4);
      expect(after.json.receivedAt).toBeTruthy();
    });

    it('records a shortfall when fewer arrive than were sent', async () => {
      const v = await makeVariant({ stock: 10 });
      const id = (await sendTransfer([{ variantId: v, quantity: 5 }])).json.id;
      const received = await asOwner('POST', `/v1/transfers/${id}/receive`, {
        items: [{ variantId: v, quantity: 3.5 }],
      });
      expect(received.status).toBe(200);
      expect(received.json.shortItems).toBe(1);
      expect(await levelOf(v, shopA)).toBe(3.5);
      const detail = await asOwner('GET', `/v1/transfers/${id}`);
      expect(detail.json.items[0]).toMatchObject({ quantitySent: 5, quantityReceived: 3.5 });
    });

    it('cannot be received twice', async () => {
      const v = await makeVariant({ stock: 10 });
      const id = (await sendTransfer([{ variantId: v, quantity: 2 }])).json.id;
      expect((await asOwner('POST', `/v1/transfers/${id}/receive`, {})).status).toBe(200);
      const again = await asOwner('POST', `/v1/transfers/${id}/receive`, {});
      expect(again.status).toBe(409);
      expect(again.json.error.message).toContain('already received');
      expect(await levelOf(v, shopA)).toBe(2);
    });

    it('can be cancelled, returning the stock to the sender', async () => {
      const v = await makeVariant({ stock: 10 });
      const id = (await sendTransfer([{ variantId: v, quantity: 6 }])).json.id;
      expect(await levelOf(v, mainA)).toBe(4);
      const cancelled = await asOwner('POST', `/v1/transfers/${id}/cancel`);
      expect(cancelled.status, cancelled.text).toBe(204);
      expect(await levelOf(v, mainA)).toBe(10);
      expect((await asOwner('GET', `/v1/transfers/${id}`)).json.status).toBe('cancelled');
      expect((await asOwner('POST', `/v1/transfers/${id}/cancel`)).status).toBe(409);
      expect((await asOwner('POST', `/v1/transfers/${id}/receive`, {})).status).toBe(409);
    });

    it('refuses to send more than is in stock, and sends nothing', async () => {
      const plenty = await makeVariant({ stock: 10 });
      const scarce = await makeVariant({ stock: 1 });
      const res = await sendTransfer([
        { variantId: plenty, quantity: 5 },
        { variantId: scarce, quantity: 3 },
      ]);
      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain('Only 1 in stock');
      expect(await levelOf(plenty, mainA)).toBe(10);
    });

    it('lists transfers for a branch, from either side, and filters by status', async () => {
      const v = await makeVariant({ stock: 20 });
      const open = (await sendTransfer([{ variantId: v, quantity: 1 }], { toBranchId: depotA }))
        .json.id;
      const done = (await sendTransfer([{ variantId: v, quantity: 1 }], { toBranchId: depotA }))
        .json.id;
      await asOwner('POST', `/v1/transfers/${done}/receive`, {});

      const fromMain = await asOwner('GET', `/v1/transfers?branchId=${mainA}&pageSize=100`);
      expect(fromMain.json.items.map((t: any) => t.id)).toEqual(
        expect.arrayContaining([open, done]),
      );
      const atDepot = await asOwner('GET', `/v1/transfers?branchId=${depotA}&pageSize=100`);
      expect(atDepot.json.items.map((t: any) => t.id)).toEqual(
        expect.arrayContaining([open, done]),
      );
      const transit = await asOwner(
        'GET',
        `/v1/transfers?branchId=${depotA}&status=in_transit&pageSize=100`,
      );
      expect(transit.json.items.map((t: any) => t.id)).toContain(open);
      expect(transit.json.items.map((t: any) => t.id)).not.toContain(done);
      expect(transit.json.items.every((t: any) => t.status === 'in_transit')).toBe(true);

      const first = await asOwner('GET', `/v1/transfers?branchId=${mainA}&pageSize=1`);
      expect(first.json.items).toHaveLength(1);
      expect(first.json.total).toBeGreaterThan(1);
    });

    it('returns an empty page, with the real total, when asked past the end', async () => {
      const v = await makeVariant({ stock: 5 });
      await sendTransfer([{ variantId: v, quantity: 1 }]);
      const first = await asOwner('GET', `/v1/transfers?branchId=${mainA}&pageSize=1`);
      const past = await asOwner('GET', `/v1/transfers?branchId=${mainA}&pageSize=1&page=99999`);
      expect(past.status).toBe(200);
      expect(past.json.items).toEqual([]);
      expect(past.json.total).toBe(first.json.total);
    });

    it('rejects invalid requests', async () => {
      const v = await makeVariant({ stock: 5 });
      const untracked = await makeVariant({ trackStock: false });
      const base = { fromBranchId: mainA, toBranchId: shopA };
      const post = (body: unknown) => asOwner('POST', '/v1/transfers', body);

      expect((await post({ ...base, items: [] })).status).toBe(400);
      expect((await post({ ...base, items: [{ variantId: v, quantity: 0 }] })).status).toBe(400);
      expect((await post({ ...base, items: [{ variantId: v, quantity: 1.0005 }] })).status).toBe(
        400,
      );
      expect(
        (
          await post({
            ...base,
            items: [
              { variantId: v, quantity: 1 },
              { variantId: v, quantity: 2 },
            ],
          })
        ).status,
      ).toBe(400);
      expect(
        (await post({ ...base, items: [{ variantId: v, quantity: 1 }], extra: 1 })).status,
      ).toBe(400);
      expect(
        (await post({ ...base, toBranchId: mainA, items: [{ variantId: v, quantity: 1 }] })).status,
      ).toBe(400);
      expect((await post({ ...base, items: [{ variantId: untracked, quantity: 1 }] })).status).toBe(
        409,
      );
      expect((await asOwner('GET', '/v1/transfers')).status).toBe(400);
      expect((await asOwner('GET', `/v1/transfers/not-a-uuid`)).status).toBe(400);
      expect(await levelOf(v, mainA)).toBe(5);
    });

    it('lets a cashier read but not send, receive or cancel', async () => {
      const v = await makeVariant({ stock: 5 });
      const id = (await sendTransfer([{ variantId: v, quantity: 1 }])).json.id;
      expect((await asCashier('GET', `/v1/transfers/${id}`)).status).toBe(200);
      expect((await asCashier('GET', `/v1/transfers?branchId=${mainA}`)).status).toBe(200);
      expect(
        (
          await asCashier('POST', '/v1/transfers', {
            fromBranchId: mainA,
            toBranchId: shopA,
            items: [{ variantId: v, quantity: 1 }],
          })
        ).status,
      ).toBe(403);
      expect((await asCashier('POST', `/v1/transfers/${id}/receive`, {})).status).toBe(403);
      expect((await asCashier('POST', `/v1/transfers/${id}/cancel`)).status).toBe(403);
    });

    it('respects branch access', async () => {
      const v = await makeVariant({ stock: 10 });
      // The limited manager works only in the second branch.
      expect((await asLimited('GET', `/v1/transfers?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/transfers?branchId=${shopA}`)).status).toBe(200);

      const denied = await asLimited('POST', '/v1/transfers', {
        fromBranchId: mainA,
        toBranchId: shopA,
        items: [{ variantId: v, quantity: 1 }],
      });
      expect(denied.status).toBe(403);

      // A transfer into his branch is visible to him and he can receive it...
      const toShop = (await sendTransfer([{ variantId: v, quantity: 2 }])).json.id;
      expect((await asLimited('GET', `/v1/transfers/${toShop}`)).status).toBe(200);
      expect((await asLimited('POST', `/v1/transfers/${toShop}/receive`, {})).status).toBe(200);

      // ...but one between two other branches does not exist as far as he can tell.
      const elsewhere = (
        await sendTransfer([{ variantId: v, quantity: 1 }], { toBranchId: depotA })
      ).json.id;
      expect((await asLimited('GET', `/v1/transfers/${elsewhere}`)).status).toBe(404);
      expect((await asLimited('POST', `/v1/transfers/${elsewhere}/receive`, {})).status).toBe(403);
    });

    it('never crosses businesses', async () => {
      const v = await makeVariant({ stock: 5 });
      const id = (await sendTransfer([{ variantId: v, quantity: 1 }])).json.id;

      expect((await asRival('GET', `/v1/transfers/${id}`)).status).toBe(404);
      expect((await asRival('GET', `/v1/transfers?branchId=${mainA}`)).status).toBe(404);
      expect((await asRival('POST', `/v1/transfers/${id}/receive`, {})).status).toBe(404);
      expect((await asRival('POST', `/v1/transfers/${id}/cancel`)).status).toBe(404);
      expect(
        (
          await asRival('POST', '/v1/transfers', {
            fromBranchId: mainB,
            toBranchId: mainA,
            items: [{ variantId: v, quantity: 1 }],
          })
        ).status,
      ).toBe(404);
      const header = await call('GET', `/v1/transfers/${id}`, {
        token: rival.token,
        business: businessA,
      });
      expect(header.status).toBe(403);
      expect((await asOwner('GET', `/v1/transfers/${id}`)).json.status).toBe('in_transit');
    });

    it('requires a token', async () => {
      const res = await call('GET', `/v1/transfers?branchId=${mainA}`, { business: businessA });
      expect(res.status).toBe(401);
    });

    it('keeps the history out of one-by-one reversal', async () => {
      const v = await makeVariant({ stock: 5 });
      const id = (await sendTransfer([{ variantId: v, quantity: 2 }])).json.id;
      const history = await asOwner('GET', `/v1/stock/movements?branchId=${mainA}&variantId=${v}`);
      const out = history.json.items.find((m: any) => m.reason === 'transfer_out');
      expect(out).toBeTruthy();
      const reverse = await asOwner('POST', `/v1/stock/movements/${out.id}/reverse`, {});
      expect(reverse.status).toBe(409);
      expect(reverse.json.error.message).toContain('belongs to a transfer');
      expect(id).toBeTruthy();
    });
  });

  describe('stocktakes', () => {
    // One count at a time per branch, so every test counts in a branch of its own.
    async function freshBranch() {
      const res = await asOwner('POST', '/v1/branches', {
        name: unique('Count branch'),
        code: unique('C')
          .toUpperCase()
          .replace(/[^A-Z0-9-]/g, '')
          .slice(0, 12),
      });
      expect(res.status, res.text).toBe(201);
      return res.json.id as string;
    }
    const newCategory = async () =>
      (await asOwner('POST', '/v1/categories', { name: unique('Scope') })).json.id as string;
    const startTake = (branchId: string, extra: Record<string, unknown> = {}) =>
      asOwner('POST', '/v1/stocktakes', { branchId, name: 'Monthly count', ...extra });

    it('counts, shows the variance, and adjusts only the difference on completion', async () => {
      const branch = await freshBranch();
      const categoryId = await newCategory();
      const shortItem = await makeVariant({ stock: 10, branch, categoryId });
      const extraItem = await makeVariant({ stock: 10, branch, categoryId });
      const skipped = await makeVariant({ stock: 10, branch, categoryId });

      const started = await startTake(branch, { name: 'End of month', categoryId });
      expect(started.status, started.text).toBe(201);
      const id = started.json.id as string;

      const detail = await asOwner('GET', `/v1/stocktakes/${id}`);
      expect(detail.json).toMatchObject({
        id,
        name: 'End of month',
        status: 'counting',
        branch: { id: branch },
        category: { id: categoryId },
      });
      expect(detail.json.progress).toMatchObject({ total: 3, counted: 0, withVariance: 0 });

      const c1 = await asOwner('PUT', `/v1/stocktakes/${id}/counts`, {
        variantId: shortItem,
        counted: 8,
      });
      expect(c1.status, c1.text).toBe(200);
      expect(c1.json).toEqual({ expected: 10, variance: -2 });
      await asOwner('PUT', `/v1/stocktakes/${id}/counts`, { variantId: extraItem, counted: 10.5 });

      const progress = await asOwner('GET', `/v1/stocktakes/${id}`);
      expect(progress.json.progress).toEqual({ total: 3, counted: 2, withVariance: 2 });

      const variance = await asOwner('GET', `/v1/stocktakes/${id}/lines?filter=variance`);
      expect(variance.json.total).toBe(2);
      const uncounted = await asOwner('GET', `/v1/stocktakes/${id}/lines?filter=uncounted`);
      expect(uncounted.json.items.map((l: any) => l.variantId)).toEqual([skipped]);
      const lines = await asOwner('GET', `/v1/stocktakes/${id}/lines`);
      expect(lines.json.items.find((l: any) => l.variantId === shortItem)).toMatchObject({
        expected: 10,
        counted: 8,
        variance: -2,
      });

      const done = await asOwner('POST', `/v1/stocktakes/${id}/complete`);
      expect(done.status, done.text).toBe(200);
      expect(done.json).toEqual({ adjusted: 2, unchanged: 0, uncounted: 1 });
      expect(await levelOf(shortItem, branch)).toBe(8);
      expect(await levelOf(extraItem, branch)).toBe(10.5);
      expect(await levelOf(skipped, branch)).toBe(10);
      expect((await asOwner('GET', `/v1/stocktakes/${id}`)).json.status).toBe('completed');

      // It cannot be changed or finished again.
      expect((await asOwner('POST', `/v1/stocktakes/${id}/complete`)).status).toBe(409);
      expect(
        (await asOwner('PUT', `/v1/stocktakes/${id}/counts`, { variantId: shortItem, counted: 1 }))
          .status,
      ).toBe(409);
    });

    it('allows one count at a time per branch and a cancelled one frees the branch', async () => {
      const branch = await freshBranch();
      await makeVariant({ stock: 1, branch });
      const first = await startTake(branch);
      expect(first.status).toBe(201);
      const second = await startTake(branch, { name: 'Another' });
      expect(second.status).toBe(409);
      expect(second.json.error.message).toContain('already in progress');

      expect((await asOwner('POST', `/v1/stocktakes/${first.json.id}/cancel`)).status).toBe(204);
      expect((await startTake(branch, { name: 'Another' })).status).toBe(201);
    });

    it('can count one category only', async () => {
      const branch = await freshBranch();
      const category = (await asOwner('POST', '/v1/categories', { name: unique('Cat') })).json.id;
      const inCategory = await asOwner('POST', '/v1/products', {
        name: unique('Cat item'),
        taxCategoryId: taxStandard,
        sku: unique('K').toUpperCase(),
        sellingPriceCents: 1000,
        categoryId: category,
        trackStock: true,
      });
      await makeVariant({ stock: 1, branch });

      const started = await startTake(branch, { categoryId: category });
      expect(started.status, started.text).toBe(201);
      const lines = await asOwner('GET', `/v1/stocktakes/${started.json.id}/lines`);
      expect(lines.json.items.map((l: any) => l.variantId)).toEqual([inCategory.json.variantId]);
      expect((await asOwner('GET', `/v1/stocktakes/${started.json.id}`)).json.category.id).toBe(
        category,
      );
    });

    it('lists stocktakes for a branch and pages the lines', async () => {
      const branch = await freshBranch();
      const categoryId = await newCategory();
      for (let i = 0; i < 3; i++) await makeVariant({ stock: 1, branch, categoryId });
      const id = (await startTake(branch, { categoryId })).json.id;
      const list = await asOwner('GET', `/v1/stocktakes?branchId=${branch}`);
      expect(list.json.total).toBe(1);
      expect(list.json.items[0]).toMatchObject({ id, status: 'counting', name: 'Monthly count' });
      expect(list.json.items[0].startedByName).toBeTruthy();

      const page1 = await asOwner('GET', `/v1/stocktakes/${id}/lines?pageSize=2`);
      expect(page1.json.items).toHaveLength(2);
      expect(page1.json.total).toBe(3);
      const past = await asOwner('GET', `/v1/stocktakes/${id}/lines?pageSize=2&page=99`);
      expect(past.json.items).toEqual([]);
      expect(past.json.total).toBe(3);
      const filtered = await asOwner('GET', `/v1/stocktakes?branchId=${branch}&status=completed`);
      expect(filtered.json.items).toEqual([]);
    });

    it('lists no stocktakes past the end of the list', async () => {
      const branch = await freshBranch();
      await makeVariant({ stock: 1, branch });
      await startTake(branch);
      const past = await asOwner('GET', `/v1/stocktakes?branchId=${branch}&pageSize=1&page=99999`);
      expect(past.status).toBe(200);
      expect(past.json.items).toEqual([]);
      expect(past.json.total).toBe(1);
    });

    it('rejects invalid requests', async () => {
      const branch = await freshBranch();
      const v = await makeVariant({ stock: 1, branch });
      const id = (await startTake(branch)).json.id;

      expect((await startTake(branch, { name: '' })).status).toBe(400);
      expect((await startTake(branch, { extra: 1 })).status).toBe(400);
      expect((await startTake('not-a-uuid')).status).toBe(400);
      const put = (body: unknown) => asOwner('PUT', `/v1/stocktakes/${id}/counts`, body);
      expect((await put({ variantId: v, counted: -1 })).status).toBe(400);
      expect((await put({ variantId: v, counted: 1.0005 })).status).toBe(400);
      expect((await put({ variantId: v })).status).toBe(400);
      expect((await put({ variantId: v, counted: 1, extra: true })).status).toBe(400);
      const outside = await makeVariant({ trackStock: false });
      expect((await put({ variantId: outside, counted: 1 })).status).toBe(404);
      expect((await put({ variantId: v, counted: null })).status).toBe(200); // clearing is allowed
      expect((await asOwner('GET', `/v1/stocktakes/${id}/lines?filter=weird`)).status).toBe(400);
    });

    it('lets a cashier read counts but not start, count or finish one', async () => {
      const branch = await freshBranch();
      const v = await makeVariant({ stock: 1, branch });
      const id = (await startTake(branch)).json.id;

      expect((await asCashier('GET', `/v1/stocktakes/${id}`)).status).toBe(200);
      expect((await asCashier('GET', `/v1/stocktakes/${id}/lines`)).status).toBe(200);
      expect((await asCashier('GET', `/v1/stocktakes?branchId=${branch}`)).status).toBe(200);
      expect(
        (await asCashier('POST', '/v1/stocktakes', { branchId: branch, name: 'Mine' })).status,
      ).toBe(403);
      expect(
        (await asCashier('PUT', `/v1/stocktakes/${id}/counts`, { variantId: v, counted: 1 }))
          .status,
      ).toBe(403);
      expect((await asCashier('POST', `/v1/stocktakes/${id}/complete`)).status).toBe(403);
      expect((await asCashier('POST', `/v1/stocktakes/${id}/cancel`)).status).toBe(403);
    });

    it('respects branch access and never crosses businesses', async () => {
      const branch = await freshBranch();
      await makeVariant({ stock: 1, branch });
      const id = (await startTake(branch)).json.id;

      // The limited manager has no access to this branch: it does not exist for him.
      expect((await asLimited('GET', `/v1/stocktakes?branchId=${branch}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/stocktakes/${id}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/stocktakes/${id}/lines`)).status).toBe(404);
      expect((await asLimited('POST', `/v1/stocktakes/${id}/complete`)).status).toBe(403);
      expect(
        (await asLimited('POST', '/v1/stocktakes', { branchId: branch, name: 'Nope' })).status,
      ).toBe(403);
      // His own branch works.
      expect(
        (await asLimited('POST', '/v1/stocktakes', { branchId: shopA, name: 'Shop count' })).status,
      ).toBe(201);

      expect((await asRival('GET', `/v1/stocktakes/${id}`)).status).toBe(404);
      expect((await asRival('GET', `/v1/stocktakes/${id}/lines`)).status).toBe(404);
      expect((await asRival('GET', `/v1/stocktakes?branchId=${branch}`)).status).toBe(404);
      expect((await asRival('POST', `/v1/stocktakes/${id}/complete`)).status).toBe(404);
      expect((await asRival('POST', `/v1/stocktakes/${id}/cancel`)).status).toBe(404);
      expect((await asOwner('GET', `/v1/stocktakes/${id}`)).json.status).toBe('counting');
    });

    it('requires a token', async () => {
      const res = await call('GET', `/v1/stocktakes?branchId=${mainA}`, { business: businessA });
      expect(res.status).toBe(401);
    });
  });
});
