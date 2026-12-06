import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestUser,
  clientFor,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Phase 9a: offline settings and the catalogue snapshot. */
describe('offline foundation', () => {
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
      createTestUser(local, 'of-owner'),
      createTestUser(local, 'of-manager'),
      createTestUser(local, 'of-cashier'),
      createTestUser(local, 'of-rival'),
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

  const settings = (who: As) => who('GET', '/v1/offline/settings');
  const enable = (who: As, enabled = true, maxAgeDays = 7) =>
    who('PUT', '/v1/offline/settings', { enabled, maxAgeDays });
  const snapshot = (who: As) => who('GET', '/v1/offline/snapshot');

  describe('the setting', () => {
    it('is off until someone switches it on, and the snapshot is refused while off', async () => {
      expect((await settings(asOwner)).json).toEqual({ enabled: false, maxAgeDays: 7 });
      expect((await settings(asCashier)).json.enabled).toBe(false);
      const res = await snapshot(asOwner);
      expect(res.status, res.text).toBe(409);
    });

    it('can be changed by the owner only, and is audited', async () => {
      expect((await enable(asCashier)).status).toBe(403);
      expect((await enable(asManager)).status).toBe(403);
      expect((await enable(asOwner, true, 3)).json).toEqual({ enabled: true, maxAgeDays: 3 });
      expect((await settings(asCashier)).json).toEqual({ enabled: true, maxAgeDays: 3 });
      expect((await enable(asOwner, true, 7)).json).toEqual({ enabled: true, maxAgeDays: 7 });
      const audit = await serviceClient(local)
        .from('audit_log')
        .select('action, metadata')
        .eq('business_id', businessA)
        .eq('action', 'offline_settings.updated');
      expect(audit.data!.length).toBeGreaterThanOrEqual(2);
      expect(audit.data![0]!.metadata).toMatchObject({ enabled: true });
    });

    it('rejects a silly keep-for period and unknown fields', async () => {
      expect((await enable(asOwner, true, 0)).status).toBe(400);
      expect((await enable(asOwner, true, 31)).status).toBe(400);
      expect(
        (await asOwner('PUT', '/v1/offline/settings', { enabled: true, maxAgeDays: 7, x: 1 }))
          .status,
      ).toBe(400);
    });

    it('is separate for each business', async () => {
      expect((await enable(asOwner)).status).toBe(200);
      expect((await settings(asRival)).json.enabled).toBe(false);
      expect((await snapshot(asRival)).status).toBe(409);
    });
  });

  describe('the snapshot', () => {
    beforeAll(async () => {
      expect((await enable(asOwner)).status).toBe(200);
    });

    it('carries what a till needs to price offline, and nothing it should not', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const res = await snapshot(asCashier);
      expect(res.status, res.text).toBe(200);
      expect(res.json).toMatchObject({
        businessId: businessA,
        timezone: 'Africa/Johannesburg',
        maxAgeDays: 7,
      });
      expect(res.json.snapshotId).toMatch(/^[0-9a-f-]{36}$/);
      const item = res.json.items.find((i: any) => i.variantId === v);
      expect(item).toMatchObject({
        priceCents: 5000,
        taxTreatment: 'standard',
        rateBps: 1500,
        tracksStock: true,
        barcodes: [],
      });
      expect(res.text).not.toMatch(/cost/i);
      expect(Object.keys(item).sort()).toEqual(
        [
          'barcodes',
          'category',
          'name',
          'priceCents',
          'productId',
          'rateBps',
          'sku',
          'taxCategory',
          'taxTreatment',
          'tracksStock',
          'unit',
          'variantId',
          'variantName',
        ].sort(),
      );
    });

    async function newProduct() {
      const res = await asOwner('POST', '/v1/products', {
        name: unique('Snap'),
        taxCategoryId: taxStandard,
        sku: unique('SN').toUpperCase(),
        sellingPriceCents: 5000,
        costPriceCents: 2000,
        trackStock: true,
      });
      expect(res.status, res.text).toBe(201);
      return res.json as { productId: string; variantId: string };
    }

    it('leaves out items that are no longer for sale', async () => {
      const { productId, variantId } = await newProduct();
      expect((await snapshot(asOwner)).json.items.some((i: any) => i.variantId === variantId)).toBe(
        true,
      );
      expect(
        (await asOwner('PATCH', `/v1/products/${productId}`, { isActive: false })).status,
      ).toBe(204);
      expect((await snapshot(asOwner)).json.items.some((i: any) => i.variantId === variantId)).toBe(
        false,
      );
    });

    it('includes barcodes', async () => {
      const { variantId } = await newProduct();
      const code = `60${Math.floor(Math.random() * 1e10)}`;
      expect((await asOwner('POST', `/v1/variants/${variantId}/barcodes`, { code })).status).toBe(
        201,
      );
      const item = (await snapshot(asOwner)).json.items.find((i: any) => i.variantId === variantId);
      expect(item.barcodes).toEqual([code]);
    });

    it('records every download, and stores an unchanged catalogue once', async () => {
      const first = await snapshot(asOwner);
      const second = await snapshot(asOwner);
      expect(second.json.snapshotId).not.toBe(first.json.snapshotId);
      expect(second.json.contentHash).toBe(first.json.contentHash);
      const service = serviceClient(local);
      const downloads = await service
        .from('catalogue_snapshots')
        .select('id')
        .eq('business_id', businessA)
        .eq('content_hash', first.json.contentHash);
      expect(downloads.data!.length).toBeGreaterThanOrEqual(2);
      const data = await service
        .from('catalogue_snapshot_data')
        .select('content_hash')
        .eq('business_id', businessA)
        .eq('content_hash', first.json.contentHash);
      expect(data.data!.length).toBe(1);
    });

    it('changes its hash when a price changes', async () => {
      const { variantId } = await newProduct();
      const before = await snapshot(asOwner);
      expect(
        (await asOwner('PATCH', `/v1/variants/${variantId}`, { sellingPriceCents: 6000 })).status,
      ).toBe(204);
      const after = await snapshot(asOwner);
      expect(after.json.contentHash).not.toBe(before.json.contentHash);
      expect(after.json.items.find((i: any) => i.variantId === variantId).priceCents).toBe(6000);
    });

    it('is refused to someone who may not sell, and never shows another business', async () => {
      limited = await createTestUser(local, 'of-limited');
      await invite(limited, await noCostRole(), null);
      const asLimited = as(
        () => limited,
        () => businessA,
      );
      expect((await snapshot(asLimited)).status).toBe(403);
      expect((await snapshot(asRival)).status).toBe(409);
      expect((await enable(asRival)).status).toBe(200);
      const theirs = await snapshot(asRival);
      expect(theirs.status).toBe(200);
      expect(theirs.json.businessId).toBe(businessB);
      expect(theirs.json.items).toEqual([]);
      expect((await call('GET', '/v1/offline/snapshot', {})).status).toBe(401);
    });

    it('cannot be read straight from the database by a browser', async () => {
      const browser = clientFor(local, owner.token);
      for (const table of ['catalogue_snapshots', 'catalogue_snapshot_data']) {
        const { data } = await browser.from(table).select('*');
        expect(data ?? []).toEqual([]);
      }
      const direct = await browser.rpc('take_catalogue_snapshot', {
        p_actor: owner.id,
        p_business_id: businessA,
      });
      expect(direct.error).not.toBeNull();
      const write = await browser
        .from('business_settings')
        .update({ offline_sales_enabled: false })
        .eq('business_id', businessA);
      expect(write.error ?? null).not.toBeUndefined();
      expect((await settings(asOwner)).json.enabled).toBe(true);
    });
  });
});
