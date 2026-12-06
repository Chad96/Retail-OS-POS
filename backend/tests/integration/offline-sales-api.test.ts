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

/** Phase 9b: offline cash sales, priced by the server from the till's snapshot. */
describe('offline sales', () => {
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
      createTestUser(local, 'os-owner'),
      createTestUser(local, 'os-manager'),
      createTestUser(local, 'os-cashier'),
      createTestUser(local, 'os-rival'),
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

  /** A role that may see reports but not costs, made directly (there is no role editor yet). */
  async function noCostRole() {
    const service = serviceClient(local);
    const role = await service
      .from('roles')
      .insert({
        business_id: businessA,
        key: `viewer_${Math.random().toString(36).slice(2, 8)}`,
        name: 'Report viewer',
        is_system: false,
      })
      .select('id')
      .single();
    await service.from('role_permissions').insert([
      { role_id: role.data!.id, permission_key: 'reports.view' },
      { role_id: role.data!.id, permission_key: 'business.view' },
      { role_id: role.data!.id, permission_key: 'branches.view' },
    ]);
    return role.data!.id as string;
  }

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

  describe('recording the sale', () => {
    it('prices it on the server, gives it an invoice number and takes the stock', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch); // 50 units, R50
      const snap = (await snapshot(asCashier)).json;
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 2 }]),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json).toMatchObject({
        totalCents: 10000,
        vatCents: 1304,
        roundingCents: 0,
        amountDueCents: 10000,
        changeCents: 0,
        replayed: false,
        status: 'synced',
        conflicts: [],
      });
      expect(res.json.invoiceNumber).toMatch(/^INV-\d{6}$/);

      const detail = await asOwner('GET', `/v1/sales/${res.json.saleId}`);
      expect(detail.json.note).toMatch(/^Offline sale OFF-/);
      expect(detail.json.items[0]).toMatchObject({ quantity: 2, unitPriceCents: 5000 });
      const stock = await asOwner('GET', `/v1/stock?branchId=${branch}&query=`);
      const line = stock.json.items.find((i: any) => i.variantId === v);
      expect(line.quantity).toBe(48);
    });

    it('rounds cash to 5 cents and works out the change itself', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch, { sellingPriceCents: 1999 });
      const snap = (await snapshot(asCashier)).json;
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 1 }], { cashTenderedCents: 2000 }),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json).toMatchObject({
        totalCents: 1999,
        roundingCents: 1,
        amountDueCents: 2000,
        changeCents: 0,
      });
    });

    it('dates the sale when it was made, so a report puts it on the right day', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const fresh = (await snapshot(asCashier)).json;
      // A snapshot downloaded two days ago, and a sale made yesterday.
      const old = await serviceClient(local)
        .from('catalogue_snapshots')
        .insert({
          business_id: businessA,
          content_hash: fresh.contentHash,
          taken_by: cashier.id,
          taken_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        })
        .select('id')
        .single();
      expect(old.error).toBeNull();
      const soldAt = new Date(Date.now() - 86_400_000).toISOString();
      const res = await offlineSale(
        asCashier,
        saleBody({ snapshotId: old.data!.id }, branch, [{ variantId: v, quantity: 1 }], {
          soldAt,
          cashTenderedCents: 5000,
        }),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.soldAt).toBe(soldAt.replace('Z', '+00:00'));
      const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', {
        timeZone: 'Africa/Johannesburg',
      });
      const report = await asOwner(
        'GET',
        `/v1/reports/sales?from=${yesterday}&to=${yesterday}&branchId=${branch}`,
      );
      expect(report.json.totals.salesCount).toBe(1);
    });

    it('records a sale sent twice once, and still answers a late retry', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      const body = saleBody(snap, branch, [{ variantId: v, quantity: 1 }], {
        cashTenderedCents: 5000,
      });
      const first = await offlineSale(asCashier, body);
      const again = await offlineSale(asCashier, body);
      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(again.json).toMatchObject({ saleId: first.json.saleId, replayed: true });
      expect(again.json.invoiceNumber).toBe(first.json.invoiceNumber);
      const stock = await asOwner('GET', `/v1/stock?branchId=${branch}&query=`);
      expect(stock.json.items.find((i: any) => i.variantId === v).quantity).toBe(49);
      // The same reference from someone else is refused.
      expect((await offlineSale(asManager, body)).status).toBe(409);
    });
  });

  describe('what differs from today is recorded, not hidden', () => {
    it('keeps the price the customer was shown, and flags the change', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      expect(
        (await asOwner('PATCH', `/v1/variants/${v}`, { sellingPriceCents: 6000 })).status,
      ).toBe(204);
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 2 }]),
      );
      expect(res.status, res.text).toBe(201);
      // Paid at the snapshot price, R50 each.
      expect(res.json.totalCents).toBe(10000);
      expect(res.json.status).toBe('needs_review');
      expect(res.json.conflicts).toEqual([
        expect.objectContaining({ kind: 'price_changed', soldCents: 5000, currentCents: 6000 }),
      ]);
    });

    it('records an item that stopped being sold since the snapshot', async () => {
      const branch = await freshBranch();
      const made = await asOwner('POST', '/v1/products', {
        name: unique('Gone'),
        taxCategoryId: taxStandard,
        sku: unique('GN').toUpperCase(),
        sellingPriceCents: 5000,
        costPriceCents: 2000,
        trackStock: true,
      });
      await asOwner('POST', '/v1/stock/adjustments', {
        branchId: branch,
        variantId: made.json.variantId,
        quantity: 5,
        reason: 'stock_in',
      });
      const snap = (await snapshot(asCashier)).json;
      await asOwner('PATCH', `/v1/products/${made.json.productId}`, { isActive: false });
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: made.json.variantId, quantity: 1 }], {
          cashTenderedCents: 5000,
        }),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.status).toBe('needs_review');
      expect(res.json.conflicts.map((c: any) => c.kind)).toContain('no_longer_for_sale');
    });

    it('flags stock that needs a recount when more was sold than counted', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 51 }], { cashTenderedCents: 255000 }),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.status).toBe('needs_review');
      expect(res.json.conflicts).toEqual([
        expect.objectContaining({ kind: 'stock_recount', quantityAfter: -1 }),
      ]);
    });

    it('keeps the facts about where the sale came from, and they cannot be rewritten', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 1 }], {
          deviceId: 'device-keep-9999',
          cashTenderedCents: 5000,
        }),
      );
      const service = serviceClient(local);
      const row = await service
        .from('offline_sales')
        .select('device_id, snapshot_id, status')
        .eq('sale_id', res.json.saleId)
        .single();
      expect(row.data).toMatchObject({
        device_id: 'device-keep-9999',
        snapshot_id: snap.snapshotId,
        status: 'synced',
      });
      const rewrite = await service
        .from('offline_sales')
        .update({ conflicts: [{ kind: 'x' }] })
        .eq('sale_id', res.json.saleId);
      expect(rewrite.error).not.toBeNull();
      const del = await service.from('offline_sales').delete().eq('sale_id', res.json.saleId);
      expect(del.error).not.toBeNull();
    });
  });

  describe('what is refused', () => {
    it('refuses a snapshot that is not recognised, is someone else’s, or is from another business', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const mine = (await snapshot(asCashier)).json;
      const items = [{ variantId: v, quantity: 1 }];
      const stranger = saleBody(mine, branch, items, {
        snapshotId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      });
      expect((await offlineSale(asCashier, stranger)).status).toBe(409);
      // The owner's snapshot cannot be used by the cashier.
      const owners = (await snapshot(asOwner)).json;
      expect((await offlineSale(asCashier, saleBody(owners, branch, items))).status).toBe(409);
      // Another business's till cannot use this business's snapshot.
      expect(
        (await asRival('PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7 })).status,
      ).toBe(200);
      expect((await offlineSale(asRival, saleBody(mine, branch, items))).status).toBe(409);
    });

    it('refuses a sale time that cannot be right', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      const items = [{ variantId: v, quantity: 1 }];
      const future = new Date(Date.now() + 3_600_000).toISOString();
      const beforeSnapshot = new Date(Date.now() - 86_400_000).toISOString();
      expect(
        (await offlineSale(asCashier, saleBody(snap, branch, items, { soldAt: future }))).status,
      ).toBe(400);
      expect(
        (await offlineSale(asCashier, saleBody(snap, branch, items, { soldAt: beforeSnapshot })))
          .status,
      ).toBe(400);
    });

    it('refuses a sale made from a catalogue older than the business allows', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const fresh = (await snapshot(asCashier)).json;
      const old = await serviceClient(local)
        .from('catalogue_snapshots')
        .insert({
          business_id: businessA,
          content_hash: fresh.contentHash,
          taken_by: cashier.id,
          taken_at: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        })
        .select('id')
        .single();
      const res = await offlineSale(
        asCashier,
        saleBody({ snapshotId: old.data!.id }, branch, [{ variantId: v, quantity: 1 }]),
      );
      expect(res.status).toBe(409);
      expect(res.json.error.message).toMatch(/older than your business allows/);
    });

    it('never takes a price, discount, customer or payment method from the till', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      const base = saleBody(snap, branch, [{ variantId: v, quantity: 1 }]);
      for (const extra of [
        { items: [{ variantId: v, quantity: 1, unitPriceCents: 1 }] },
        { items: [{ variantId: v, quantity: 1, discount: { type: 'percent', value: 10 } }] },
        { discount: { type: 'percent', value: 10 } },
        { customerId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' },
        { payments: [{ method: 'card', amountCents: 5000, reference: 'X' }] },
        { totalCents: 1 },
        { cashierId: owner.id },
        { businessId: businessB },
      ]) {
        const res = await offlineSale(asCashier, { ...base, idempotencyKey: idem(), ...extra });
        expect(res.status, JSON.stringify(extra)).toBe(400);
      }
    });

    it('refuses short cash, an item the till did not have, and a bad reference', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      expect(
        (
          await offlineSale(
            asCashier,
            saleBody(snap, branch, [{ variantId: v, quantity: 2 }], { cashTenderedCents: 1000 }),
          )
        ).status,
      ).toBe(400);
      const later = await makeVariant(branch); // created after the snapshot was taken
      expect(
        (await offlineSale(asCashier, saleBody(snap, branch, [{ variantId: later, quantity: 1 }])))
          .status,
      ).toBe(400);
      expect(
        (
          await offlineSale(
            asCashier,
            saleBody(snap, branch, [{ variantId: v, quantity: 1 }], { idempotencyKey: 'short' }),
          )
        ).status,
      ).toBe(400);
    });

    it('still needs an open register where the branch has one', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      expect(
        (await asOwner('POST', '/v1/registers', { branchId: branch, name: unique('Till') })).status,
      ).toBe(201);
      const snap = (await snapshot(asCashier)).json;
      const res = await offlineSale(
        asCashier,
        saleBody(snap, branch, [{ variantId: v, quantity: 1 }], { cashTenderedCents: 5000 }),
      );
      expect(res.status).toBe(409);
      expect(res.json.error.message).toMatch(/Open your register/);
    });

    it('refuses someone who may not sell', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const snap = (await snapshot(asCashier)).json;
      limited = await createTestUser(local, 'os-limited');
      await invite(limited, await noCostRole(), null);
      const asLimited = as(
        () => limited,
        () => businessA,
      );
      expect(
        (await offlineSale(asLimited, saleBody(snap, branch, [{ variantId: v, quantity: 1 }])))
          .status,
      ).toBe(403);
    });
  });
});
