import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Phase 9c: reviewing offline sales the server flagged. */
describe('offline sale review', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let owner: TestUser;
  let manager: TestUser;
  let cashier: TestUser;
  let rival: TestUser;
  let businessA: string;
  let businessB: string;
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
      json: (response.headers['content-type']?.toString().includes('json')
        ? JSON.parse(response.body)
        : undefined) as any,
    };
  }
  type As = (method: Method, url: string, body?: unknown) => ReturnType<typeof call>;
  const as =
    (user: () => TestUser, business: () => string): As =>
    (method, url, body) =>
      call(method, url, { token: user().token, business: business(), body });
  const asOwner = as(
    () => owner,
    () => businessA,
  );
  const asManager = as(
    () => manager,
    () => businessA,
  );
  const asCashier = as(
    () => cashier,
    () => businessA,
  );
  const asRival = as(
    () => rival,
    () => businessB,
  );
  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;

  /** A product with a R50.00 (incl. VAT) price and R20.00 cost, with stock at one branch. */
  async function makeVariant(branchId: string, extra: Record<string, unknown> = {}) {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: 5000,
      costPriceCents: 2000,
      trackStock: true,
      ...extra,
    });
    expect(res.status, res.text).toBe(201);
    await asOwner('POST', '/v1/stock/adjustments', {
      branchId,
      variantId: res.json.variantId,
      quantity: 50,
      reason: 'stock_in',
    });
    return res.json.variantId as string;
  }

  let branchSeq = 0;
  /** A fresh branch, so each test reads only its own sales. */
  async function freshBranch() {
    const code = `B${++branchSeq}${Math.floor(Math.random() * 900 + 100)}`;
    const res = await asOwner('POST', '/v1/branches', { name: `Branch ${code}`, code });
    expect(res.status, res.text).toBe(201);
    return res.json.id as string;
  }

  async function join(user: TestUser, role: string) {
    const invite = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: { email: user.email, roleId: roles[role], allBranches: true, branchIds: [] },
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
    [owner, manager, cashier, rival] = await Promise.all([
      createTestUser(local, 'or-owner'),
      createTestUser(local, 'or-manager'),
      createTestUser(local, 'or-cashier'),
      createTestUser(local, 'or-rival'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Reports Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Reports Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(manager, 'manager');
    await join(cashier, 'cashier');
    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  let limited: TestUser;

  async function invite(user: TestUser, roleId: string, branchIds: string[] | null) {
    const res = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: {
        email: user.email,
        roleId,
        allBranches: branchIds === null,
        branchIds: branchIds ?? [],
      },
    });
    expect(res.status, res.text).toBe(201);
    const accept = await call('POST', '/v1/invitations/accept', {
      token: user.token,
      body: { token: res.json.token },
    });
    expect(accept.status).toBe(200);
  }

  const snapshot = (who: As) => who('GET', '/v1/offline/snapshot');
  let refSeq = 0;
  const idem = () => `os${Math.random().toString(36).slice(2, 12)}${++refSeq}`.padEnd(12, '0');

  /** An offline sale body; override any field. */
  const saleBody = (
    snap: any,
    branchId: string,
    items: Array<{ variantId: string; quantity: number }>,
    extra: Record<string, unknown> = {},
  ) => ({
    idempotencyKey: idem(),
    branchId,
    snapshotId: snap.snapshotId,
    soldAt: new Date().toISOString(),
    deviceId: 'device-aaaa-1111',
    localRef: `OFF-${++refSeq}-${Math.random().toString(36).slice(2, 6)}`,
    items,
    cashTenderedCents: 10000,
    ...extra,
  });
  const offlineSale = (who: As, body: unknown) => who('POST', '/v1/offline/sales', body);

  beforeAll(async () => {
    expect(
      (await asOwner('PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 })).status,
    ).toBe(200);
  });

  const review = (who: As, query = '') => who('GET', `/v1/offline/review${query}`);
  const markReviewed = (who: As, saleId: string, body: unknown = {}) =>
    who('POST', `/v1/offline/sales/${saleId}/review`, body);

  /** An offline sale at a branch, from the person's own snapshot. */
  async function offlineSaleAt(
    who: As,
    branch: string,
    variantId: string,
    quantity: number,
    tendered = quantity * 5000,
  ) {
    const snap = (await snapshot(who)).json;
    const res = await offlineSale(
      who,
      saleBody(snap, branch, [{ variantId, quantity }], { cashTenderedCents: tendered }),
    );
    expect(res.status, res.text).toBe(201);
    return res.json;
  }

  describe('what a manager sees', () => {
    it('lists only flagged sales as waiting, with what differed', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const clean = await offlineSaleAt(asCashier, branch, v, 1);
      expect(clean.status).toBe('synced');

      // A price changes while a till is offline.
      const snap = (await snapshot(asCashier)).json;
      expect(
        (await asOwner('PATCH', `/v1/variants/${v}`, { sellingPriceCents: 6000 })).status,
      ).toBe(204);
      const flagged = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 2 }]),
      );
      expect(flagged.json.status).toBe('needs_review');

      const waiting = await review(asManager, `?branchId=${branch}`);
      expect(waiting.status, waiting.text).toBe(200);
      expect(waiting.json.total).toBe(1);
      expect(waiting.json.items).toHaveLength(1);
      expect(waiting.json.items[0]).toMatchObject({
        saleId: flagged.json.saleId,
        invoiceNumber: flagged.json.invoiceNumber,
        totalCents: 10000,
        status: 'needs_review',
        branchId: branch,
      });
      expect(waiting.json.items[0].conflicts).toEqual([
        expect.objectContaining({ kind: 'price_changed', soldCents: 5000, currentCents: 6000 }),
      ]);
      // A sale with nothing to review is not in the waiting list, but is in "all".
      const all = await review(asManager, `?branchId=${branch}&status=all`);
      expect(all.json.total).toBe(2);
    });

    it('catches two disconnected tills selling the same stock', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch); // 50 counted
      // Both tills downloaded the catalogue and sold 30 each while offline.
      const first = await offlineSaleAt(asCashier, branch, v, 30);
      const second = await offlineSaleAt(asManager, branch, v, 30);
      expect(first.status).toBe('synced'); // 20 left
      expect(second.status).toBe('needs_review'); // -10
      expect(second.conflicts).toEqual([
        expect.objectContaining({ kind: 'stock_recount', quantityAfter: -10 }),
      ]);
      const stock = await asOwner('GET', `/v1/stock?branchId=${branch}&query=`);
      expect(stock.json.items.find((i: any) => i.variantId === v).quantity).toBe(-10);
      const waiting = await review(asOwner, `?branchId=${branch}`);
      expect(waiting.json.items.map((i: any) => i.saleId)).toEqual([second.saleId]);
    });

    it('counts what is waiting across the branches the person may use', async () => {
      const a = await freshBranch();
      const b = await freshBranch();
      const va = await makeVariant(a);
      const vb = await makeVariant(b);
      await offlineSaleAt(asCashier, a, va, 51, 255000); // negative stock: flagged
      await offlineSaleAt(asCashier, b, vb, 51, 255000);
      const here = await review(asManager, `?branchId=${a}`);
      const everywhere = await review(asManager);
      expect(here.json.awaitingReview).toBe(1);
      expect(everywhere.json.awaitingReview).toBeGreaterThanOrEqual(2);
    });

    it('pages the list and rejects a bad request', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      await offlineSaleAt(asCashier, branch, v, 51, 255000);
      const w = await makeVariant(branch);
      await offlineSaleAt(asCashier, branch, w, 51, 255000);
      const page1 = await review(asManager, `?branchId=${branch}&pageSize=1&page=1`);
      const page2 = await review(asManager, `?branchId=${branch}&pageSize=1&page=2`);
      expect(page1.json.items).toHaveLength(1);
      expect(page2.json.items).toHaveLength(1);
      expect(page1.json.items[0].saleId).not.toBe(page2.json.items[0].saleId);
      expect(page1.json.total).toBe(2);
      for (const bad of ['?status=nope', '?pageSize=0', '?pageSize=101', '?extra=1', '?page=0']) {
        expect((await review(asManager, bad)).status, bad).toBe(400);
      }
    });
  });

  describe('reviewing', () => {
    it('records that a person looked, and leaves the sale exactly as it was', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      await asOwner('PATCH', `/v1/variants/${v}`, { sellingPriceCents: 6000 });
      const sale = (
        await offlineSale(asCashier, saleBody(snap, branch, [{ variantId: v, quantity: 2 }]))
      ).json;
      const before = await asOwner('GET', `/v1/sales/${sale.saleId}`);
      const stockBefore = await asOwner('GET', `/v1/stock?branchId=${branch}&query=`);

      const done = await markReviewed(asManager, sale.saleId, {
        note: 'Price was changed mid-day',
      });
      expect(done.status, done.text).toBe(200);
      expect(done.json).toMatchObject({ saleId: sale.saleId, status: 'reviewed', ownSale: false });

      const after = await asOwner('GET', `/v1/sales/${sale.saleId}`);
      expect(after.json.totalCents).toBe(before.json.totalCents);
      expect(after.json.invoiceNumber).toBe(before.json.invoiceNumber);
      const stockAfter = await asOwner('GET', `/v1/stock?branchId=${branch}&query=`);
      expect(stockAfter.json.items).toEqual(stockBefore.json.items);

      const waiting = await review(asManager, `?branchId=${branch}`);
      expect(waiting.json.items).toHaveLength(0);
      const reviewed = await review(asManager, `?branchId=${branch}&status=reviewed`);
      expect(reviewed.json.items[0]).toMatchObject({
        saleId: sale.saleId,
        status: 'reviewed',
        reviewNote: 'Price was changed mid-day',
      });
      expect(reviewed.json.items[0].reviewedByName).not.toBe('');
      expect(reviewed.json.items[0].reviewedAt).toBeTruthy();
      // The conflicts that were found stay on record.
      expect(reviewed.json.items[0].conflicts[0].kind).toBe('price_changed');

      const audit = await serviceClient(local)
        .from('audit_log')
        .select('action, metadata')
        .eq('entity_id', sale.saleId)
        .eq('action', 'offline_sale.reviewed');
      expect(audit.data).toHaveLength(1);
      expect(audit.data![0]!.metadata).toMatchObject({ own_sale: false, conflicts: 1 });
    });

    it('reviews a sale once, and refuses one with nothing to review or that does not exist', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const flagged = await offlineSaleAt(asCashier, branch, v, 51, 255000);
      expect((await markReviewed(asManager, flagged.saleId)).status).toBe(200);
      expect((await markReviewed(asManager, flagged.saleId)).status).toBe(409);

      const w = await makeVariant(branch);
      const clean = await offlineSaleAt(asCashier, branch, w, 1);
      expect((await markReviewed(asManager, clean.saleId)).status).toBe(409);
      expect((await markReviewed(asManager, '3f2504e0-4f89-41d3-9a0c-0305e82c3301')).status).toBe(
        404,
      );
    });

    it('records when a manager reviews a sale they made themselves', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const mine = await offlineSaleAt(asManager, branch, v, 51, 255000);
      const done = await markReviewed(asManager, mine.saleId, { note: 'Miscounted' });
      expect(done.json.ownSale).toBe(true);
      const audit = await serviceClient(local)
        .from('audit_log')
        .select('metadata')
        .eq('entity_id', mine.saleId)
        .eq('action', 'offline_sale.reviewed');
      expect(audit.data![0]!.metadata).toMatchObject({ own_sale: true });
    });

    it('limits the note and rejects unknown fields', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const flagged = await offlineSaleAt(asCashier, branch, v, 51, 255000);
      expect(
        (await markReviewed(asManager, flagged.saleId, { note: 'x'.repeat(501) })).status,
      ).toBe(400);
      expect((await markReviewed(asManager, flagged.saleId, { status: 'synced' })).status).toBe(
        400,
      );
      expect((await markReviewed(asManager, flagged.saleId, { note: 'ok' })).status).toBe(200);
    });
  });

  describe('who may', () => {
    it('keeps cashiers out, and every other business', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const flagged = await offlineSaleAt(asCashier, branch, v, 51, 255000);
      expect((await review(asCashier)).status).toBe(403);
      expect((await markReviewed(asCashier, flagged.saleId)).status).toBe(403);
      // Another business sees nothing of it and cannot review it.
      const rivals = await review(asRival);
      expect(rivals.status).toBe(200);
      expect(rivals.json.items.find((i: any) => i.saleId === flagged.saleId)).toBeUndefined();
      expect((await markReviewed(asRival, flagged.saleId)).status).toBe(404);
      expect((await review(asRival, `?branchId=${branch}`)).status).toBe(404);
    });

    it('limits a branch-restricted reviewer to their own branches', async () => {
      const mine = await freshBranch();
      const other = await freshBranch();
      const vm = await makeVariant(mine);
      const vo = await makeVariant(other);
      const sMine = await offlineSaleAt(asCashier, mine, vm, 51, 255000);
      const sOther = await offlineSaleAt(asCashier, other, vo, 51, 255000);

      const service = serviceClient(local);
      const role = await service
        .from('roles')
        .insert({
          business_id: businessA,
          key: `reviewer_${Math.random().toString(36).slice(2, 8)}`,
          name: 'Reviewer',
          is_system: false,
        })
        .select('id')
        .single();
      await service.from('role_permissions').insert(
        ['offline.review', 'sales.view', 'business.view', 'branches.view'].map((key) => ({
          role_id: role.data!.id,
          permission_key: key,
        })),
      );
      limited = await createTestUser(local, 'or-reviewer');
      await invite(limited, role.data!.id as string, [mine]);
      const asReviewer = as(
        () => limited,
        () => businessA,
      );

      const list = await review(asReviewer);
      const ids = list.json.items.map((i: any) => i.saleId);
      expect(ids).toContain(sMine.saleId);
      expect(ids).not.toContain(sOther.saleId);
      expect((await review(asReviewer, `?branchId=${other}`)).status).toBe(403);
      expect((await markReviewed(asReviewer, sOther.saleId)).status).toBe(403);
      expect((await markReviewed(asReviewer, sMine.saleId)).status).toBe(200);
    });

    it('gives owners and managers the permission, and no one else', async () => {
      const permissionsOf = async (who: As) =>
        (await who('GET', '/v1/me')).json.memberships.find((m: any) => m.businessId === businessA)
          .permissions as string[];
      expect(await permissionsOf(asOwner)).toContain('offline.review');
      expect(await permissionsOf(asManager)).toContain('offline.review');
      expect(await permissionsOf(asCashier)).not.toContain('offline.review');
    });
  });
});
