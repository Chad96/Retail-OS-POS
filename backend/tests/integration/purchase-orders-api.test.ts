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

/** Phase 6a: suppliers and purchase orders. */
describe('suppliers and purchase orders', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;

  let owner: TestUser;
  let manager: TestUser;
  let cashier: TestUser;
  let rival: TestUser;
  let limited: TestUser; // manager who can only use the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string;
  let roles: Record<string, string>;
  let taxStandard: string;
  let supplierId: string;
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
  const asLimited = as(
    () => limited,
    () => businessA,
  );

  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;

  async function makeVariant(options: { trackStock?: boolean } = {}) {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: 5000,
      costPriceCents: 2000,
      trackStock: options.trackStock ?? true,
    });
    expect(res.status, res.text).toBe(201);
    return res.json.variantId as string;
  }

  async function makeSupplier(who: As = asOwner, name = unique('Supplier')) {
    const res = await who('POST', '/v1/suppliers', { name });
    expect(res.status, res.text).toBe(201);
    return res.json.id as string;
  }

  const body = (lines: unknown[], extra: Record<string, unknown> = {}) => ({
    supplierId,
    branchId: mainA,
    lines,
    ...extra,
  });
  const line = (variantId: string, quantity: number, unitCostCents: number) => ({
    variantId,
    quantity,
    unitCostCents,
  });
  const draft = async (
    lines: unknown[],
    who: As = asOwner,
    extra: Record<string, unknown> = {},
  ) => {
    const res = await who('POST', '/v1/purchase-orders', body(lines, extra));
    expect(res.status, res.text).toBe(201);
    return res.json as any;
  };
  const submit = (who: As, po: { id: string; version: number }) =>
    who('POST', `/v1/purchase-orders/${po.id}/submit`, { version: po.version });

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
    [owner, manager, cashier, rival, limited] = await Promise.all([
      createTestUser(local, 'po-owner'),
      createTestUser(local, 'po-manager'),
      createTestUser(local, 'po-cashier'),
      createTestUser(local, 'po-rival'),
      createTestUser(local, 'po-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Buying Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Buying Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    shopA = (await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' })).json.id;
    mainA = (await asOwner('GET', '/v1/branches')).json.find((x: any) => x.code === 'MAIN').id;
    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(manager, 'manager', true);
    await join(cashier, 'cashier', true);
    await join(limited, 'manager', false, [shopA]);
    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
    supplierId = await makeSupplier(asOwner, 'Cape Wholesalers');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('suppliers', () => {
    it('are added by owners and managers, and read back with their details', async () => {
      const made = await asManager('POST', '/v1/suppliers', {
        name: 'Karoo Dairy',
        contactName: 'Pieter',
        phone: '023 555 0101',
        email: 'orders@karoodairy.example',
        vatNumber: '4987654321',
        paymentTerms: '30 days from invoice',
        notes: 'Delivers on Tuesdays',
      });
      expect(made.status, made.text).toBe(201);
      expect(made.json).toMatchObject({
        name: 'Karoo Dairy',
        contactName: 'Pieter',
        paymentTerms: '30 days from invoice',
        isActive: true,
      });
      const read = await asOwner('GET', `/v1/suppliers/${made.json.id}`);
      expect(read.json.email).toBe('orders@karoodairy.example');
    });

    it('keep one name per business, ignoring case, and validate what is typed', async () => {
      expect((await asOwner('POST', '/v1/suppliers', { name: 'cape wholesalers' })).status).toBe(
        409,
      );
      expect((await asOwner('POST', '/v1/suppliers', { name: 'x' })).status).toBe(400);
      const badEmail = await asOwner('POST', '/v1/suppliers', {
        name: 'Okay Name',
        email: 'not-an-email',
      });
      expect(badEmail.status).toBe(400);
      const badVat = await asOwner('POST', '/v1/suppliers', { name: 'Okay Name', vatNumber: '12' });
      expect(badVat.status).toBe(400);
      const unknown = await asOwner('POST', '/v1/suppliers', {
        name: 'Okay Name',
        isActive: false,
      });
      expect(unknown.status).toBe(400);
    });

    it('can be edited, have fields cleared, and be archived, then filtered', async () => {
      const id = await makeSupplier(asOwner, 'Edit Me Ltd');
      const edit = await asOwner('PATCH', `/v1/suppliers/${id}`, {
        phone: '021 555 0100',
        notes: 'Hello',
      });
      expect(edit.status).toBe(204);
      expect((await asOwner('PATCH', `/v1/suppliers/${id}`, { notes: null })).status).toBe(204);
      const read = await asOwner('GET', `/v1/suppliers/${id}`);
      expect(read.json).toMatchObject({ phone: '021 555 0100', notes: null });
      expect((await asOwner('PATCH', `/v1/suppliers/${id}`, {})).status).toBe(400);

      expect((await asOwner('PATCH', `/v1/suppliers/${id}`, { isActive: false })).status).toBe(204);
      const active = await asOwner('GET', '/v1/suppliers?query=Edit%20Me');
      expect(active.json.items.map((s: any) => s.id)).not.toContain(id);
      const archived = await asOwner('GET', '/v1/suppliers?status=archived&query=Edit%20Me');
      expect(archived.json.items.map((s: any) => s.id)).toContain(id);
      const all = await asOwner('GET', '/v1/suppliers?status=all&query=edit%20me');
      expect(all.json.items.map((s: any) => s.id)).toContain(id);
    });

    it('are for people who may see costs: a cashier has no access, and other businesses see nothing', async () => {
      expect((await asCashier('GET', '/v1/suppliers')).status).toBe(403);
      expect((await asCashier('POST', '/v1/suppliers', { name: 'Sneaky Supplies' })).status).toBe(
        403,
      );
      expect((await asRival('GET', `/v1/suppliers/${supplierId}`)).status).toBe(404);
      const hijack = await asRival('PATCH', `/v1/suppliers/${supplierId}`, { name: 'Hijacked' });
      expect(hijack.status).toBe(404);
      const rivals = await asRival('GET', '/v1/suppliers?status=all');
      expect(rivals.json.items.map((s: any) => s.id)).not.toContain(supplierId);
      expect((await call('GET', '/v1/suppliers')).status).toBe(401);
      const insert = await clientFor(local, owner.token)
        .from('suppliers')
        .insert({ business_id: businessA, name: 'Browser Made' });
      expect(insert.error).not.toBeNull();
    });
  });

  describe('a draft purchase order', () => {
    it('is priced by the database, has no number yet, and reads back', async () => {
      const a = await makeVariant();
      const b = await makeVariant();
      const po = await draft([line(a, 10, 4500), line(b, 2.5, 1999)], asOwner, {
        expectedDate: '2027-01-15',
        supplierReference: 'QUOTE-77',
        note: 'Needed before the holidays',
      });
      // 10 x R45.00 = R450.00; 2.5 x R19.99 = R49.975, rounded half up to R49.98.
      expect(po).toMatchObject({
        status: 'draft',
        poNumber: null,
        version: 1,
        totalCents: 45000 + 4998,
        lineCount: 2,
        supplierReference: 'QUOTE-77',
        expectedDate: '2027-01-15',
        supplier: { id: supplierId, name: 'Cape Wholesalers' },
        branch: { id: mainA, name: 'Main' },
      });
      expect(
        po.lines.map((l: any) => [l.lineNo, l.quantity, l.unitCostCents, l.lineTotalCents]),
      ).toEqual([
        [1, 10, 4500, 45000],
        [2, 2.5, 1999, 4998],
      ]);
      expect(po.lines[0].description).toContain('Item');
      expect(po.createdByName).toBeTruthy();
    });

    it('does not accept totals, numbers, status or other unknown fields', async () => {
      const v = await makeVariant();
      const extras = [
        { totalCents: 1 },
        { poNumber: 'PO-000001' },
        { status: 'approved' },
        { createdBy: manager.id },
      ];
      for (const extra of extras) {
        const res = await asOwner('POST', '/v1/purchase-orders', body([line(v, 1, 100)], extra));
        expect(res.status).toBe(400);
      }
      const tampered = await asOwner(
        'POST',
        '/v1/purchase-orders',
        body([{ ...line(v, 1, 100), lineTotalCents: 1 }]),
      );
      expect(tampered.status).toBe(400);
    });

    it('rejects empty, repeated and malformed lines, and dates and text that are not valid', async () => {
      const v = await makeVariant();
      const post = (lines: unknown[], extra: Record<string, unknown> = {}) =>
        asOwner('POST', '/v1/purchase-orders', body(lines, extra));
      expect((await post([])).status).toBe(400);
      expect((await post([line(v, 1, 100), line(v, 2, 100)])).status).toBe(400);
      expect((await post([line(v, 0, 100)])).status).toBe(400);
      expect((await post([line(v, -1, 100)])).status).toBe(400);
      expect((await post([line(v, 0.0005, 100)])).status).toBe(400);
      expect((await post([line(v, 1, -5)])).status).toBe(400);
      expect((await post([line(v, 1, 10.5)])).status).toBe(400);
      expect((await post([line(v, 1, 100)], { expectedDate: '2027-13-45' })).status).toBe(400);
      expect((await post([line(v, 1, 100)], { expectedDate: 'soon' })).status).toBe(400);
      const longRef = await post([line(v, 1, 100)], { supplierReference: 'x'.repeat(61) });
      expect(longRef.status).toBe(400);
    });

    it('refuses items that cannot be bought for stock, and suppliers that cannot be ordered from', async () => {
      const untracked = await makeVariant({ trackStock: false });
      const refused = await asOwner('POST', '/v1/purchase-orders', body([line(untracked, 1, 100)]));
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);

      const archivedVariant = await makeVariant();
      const products = (await asOwner('GET', '/v1/products?pageSize=100')).json.items;
      const product = products.find((p: any) => p.defaultVariant.id === archivedVariant);
      await asOwner('PATCH', `/v1/products/${product.id}`, { isActive: false });
      const archived = await asOwner(
        'POST',
        '/v1/purchase-orders',
        body([line(archivedVariant, 1, 100)]),
      );
      expect(archived.status).toBe(409);

      const missing = body([line('00000000-0000-0000-0000-000000000000', 1, 100)]);
      expect((await asOwner('POST', '/v1/purchase-orders', missing)).status).toBe(404);
      const theirTax = (await asRival('GET', '/v1/tax-categories')).json[0].id;
      const theirs = await asRival('POST', '/v1/products', {
        name: 'Rival Item',
        taxCategoryId: theirTax,
        sku: unique('R').toUpperCase(),
        sellingPriceCents: 100,
        costPriceCents: 50,
        trackStock: true,
      });
      const crossed = await asOwner(
        'POST',
        '/v1/purchase-orders',
        body([line(theirs.json.variantId, 1, 100)]),
      );
      expect(crossed.status).toBe(404);

      const v = await makeVariant();
      const gone = await makeSupplier(asOwner, 'Gone Goods');
      await asOwner('PATCH', `/v1/suppliers/${gone}`, { isActive: false });
      const fromGone = await asOwner(
        'POST',
        '/v1/purchase-orders',
        body([line(v, 1, 100)], { supplierId: gone }),
      );
      expect(fromGone.status).toBe(409);
      const noSupplier = await asOwner(
        'POST',
        '/v1/purchase-orders',
        body([line(v, 1, 100)], { supplierId: '00000000-0000-0000-0000-000000000000' }),
      );
      expect(noSupplier.status).toBe(404);
    });

    it('can be edited by version, and a stale or missing version is refused', async () => {
      const a = await makeVariant();
      const b = await makeVariant();
      const po = await draft([line(a, 1, 1000)]);
      const edited = await asOwner('PUT', `/v1/purchase-orders/${po.id}`, {
        ...body([line(a, 4, 1000), line(b, 2, 500)], { note: 'Changed' }),
        version: po.version,
      });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json).toMatchObject({
        version: 2,
        totalCents: 5000,
        lineCount: 2,
        note: 'Changed',
      });

      // Someone still holding version 1 cannot overwrite it.
      const stale = await asOwner('PUT', `/v1/purchase-orders/${po.id}`, {
        ...body([line(a, 9, 1000)]),
        version: 1,
      });
      expect(stale.status).toBe(409);
      expect(stale.json.error.message).toMatch(/Someone else changed/);
      const noVersion = await asOwner(
        'PUT',
        `/v1/purchase-orders/${po.id}`,
        body([line(a, 9, 1000)]),
      );
      expect(noVersion.status).toBe(400);
      expect((await asOwner('GET', `/v1/purchase-orders/${po.id}`)).json.totalCents).toBe(5000);
    });
  });

  describe('submitting', () => {
    it('approves an order at or below the threshold straight away, and numbers it', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 10, 10000)]); // R1 000.00
      const sent = await submit(asOwner, po);
      expect(sent.status, sent.text).toBe(200);
      expect(sent.json).toMatchObject({
        status: 'approved',
        approvalRequired: false,
        approvedOwn: true,
        version: 1,
      });
      expect(sent.json.poNumber).toMatch(/^PO-\d{6}$/);
      expect(sent.json.submittedByName).toBeTruthy();
      expect(sent.json.approvedByName).toBeTruthy();
    });

    it('takes numbers only when submitted, in order, with none burned by drafts', async () => {
      const v = await makeVariant();
      const d1 = await draft([line(v, 1, 1000)]);
      const d2 = await draft([line(v, 1, 1000)]);
      await draft([line(v, 1, 1000)]); // an abandoned draft
      const first = await submit(asOwner, d1);
      const second = await submit(asOwner, d2);
      const n1 = Number(first.json.poNumber.slice(3));
      const n2 = Number(second.json.poNumber.slice(3));
      expect(n2).toBe(n1 + 1);
    });

    it('holds an order above the threshold for approval, and a manager approves it', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 100, 7000)]); // R7 000.00, above the R5 000 default
      const sent = await submit(asOwner, po);
      expect(sent.json).toMatchObject({
        status: 'submitted',
        approvalRequired: true,
        approvedByName: null,
      });

      const approved = await asManager('POST', `/v1/purchase-orders/${po.id}/approve`);
      expect(approved.status, approved.text).toBe(200);
      expect(approved.json).toMatchObject({ status: 'approved', approvedOwn: false });
      expect(approved.json.approvedByName).toBeTruthy();
      expect(approved.json.poNumber).toBe(sent.json.poNumber);
      // Approved once only.
      expect((await asOwner('POST', `/v1/purchase-orders/${po.id}/approve`)).status).toBe(409);
    });

    it('lets someone approve their own order, and records that it was their own', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 100, 7000)]);
      await submit(asOwner, po);
      const own = await asOwner('POST', `/v1/purchase-orders/${po.id}/approve`);
      expect(own.status, own.text).toBe(200);
      expect(own.json.approvedOwn).toBe(true);
      const { data } = await serviceClient(local)
        .from('audit_log')
        .select('metadata')
        .eq('business_id', businessA)
        .eq('action', 'purchase_order.approved')
        .eq('entity_id', po.id);
      expect((data?.[0] as any).metadata.own_order).toBe(true);
    });

    it('cannot be submitted empty, twice, or from a stale version, and a cashier cannot submit', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      const byCashier = await asCashier('POST', `/v1/purchase-orders/${po.id}/submit`, {
        version: 1,
      });
      expect(byCashier.status).toBe(403);
      const stale = await asOwner('POST', `/v1/purchase-orders/${po.id}/submit`, { version: 99 });
      expect(stale.status).toBe(409);
      expect((await asOwner('POST', `/v1/purchase-orders/${po.id}/submit`, {})).status).toBe(400);
      expect((await submit(asOwner, po)).status).toBe(200);
      expect((await submit(asOwner, po)).status).toBe(409);
    });

    it('lets only one of two simultaneous submissions through, with one number', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      const results = await Promise.all([submit(asOwner, po), submit(asManager, po)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const detail = await asOwner('GET', `/v1/purchase-orders/${po.id}`);
      expect(detail.json.poNumber).toMatch(/^PO-\d{6}$/);
    });

    it('lets only one of two simultaneous approvals through', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 100, 7000)]);
      await submit(asOwner, po);
      const results = await Promise.all([
        asOwner('POST', `/v1/purchase-orders/${po.id}/approve`),
        asManager('POST', `/v1/purchase-orders/${po.id}/approve`),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    });
  });

  describe('the approval threshold', () => {
    it('is a setting managers can read and change, and an order above the new threshold waits', async () => {
      expect((await asCashier('GET', '/v1/purchasing/settings')).status).toBe(403);
      const before = await asManager('GET', '/v1/purchasing/settings');
      expect(before.json).toEqual({ approvalThresholdCents: 500000 });
      const byCashier = await asCashier('PUT', '/v1/purchasing/settings', {
        approvalThresholdCents: 1,
      });
      expect(byCashier.status).toBe(403);
      const negative = await asOwner('PUT', '/v1/purchasing/settings', {
        approvalThresholdCents: -1,
      });
      expect(negative.status).toBe(400);
      const extra = await asOwner('PUT', '/v1/purchasing/settings', {
        approvalThresholdCents: 1,
        other: 1,
      });
      expect(extra.status).toBe(400);

      // Every order now needs approval.
      const zero = await asOwner('PUT', '/v1/purchasing/settings', { approvalThresholdCents: 0 });
      expect(zero.json).toEqual({ approvalThresholdCents: 0 });
      const v = await makeVariant();
      const po = await draft([line(v, 1, 100)]);
      expect((await submit(asOwner, po)).json.status).toBe('submitted');

      // Put it back, so the other tests are unaffected.
      await asOwner('PUT', '/v1/purchasing/settings', { approvalThresholdCents: 500000 });
      const { data } = await serviceClient(local)
        .from('audit_log')
        .select('metadata')
        .eq('business_id', businessA)
        .eq('action', 'purchasing.threshold_changed');
      expect((data ?? []).length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('declining', () => {
    it('sends an order back to a draft with a reason, keeps its number, and it can be sent again', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 100, 7000)]);
      const sent = await submit(asOwner, po);
      expect((await asManager('POST', `/v1/purchase-orders/${po.id}/decline`, {})).status).toBe(
        400,
      );
      const byCashier = await asCashier('POST', `/v1/purchase-orders/${po.id}/decline`, {
        reason: 'No',
      });
      expect(byCashier.status).toBe(403);

      const declined = await asManager('POST', `/v1/purchase-orders/${po.id}/decline`, {
        reason: 'Too much stock already',
      });
      expect(declined.status, declined.text).toBe(200);
      expect(declined.json).toMatchObject({
        status: 'draft',
        declineReason: 'Too much stock already',
        poNumber: sent.json.poNumber,
      });
      expect(declined.json.declinedByName).toBeTruthy();
      expect(declined.json.version).toBe(sent.json.version + 1);

      // It can be changed and sent again, with the same number.
      const edited = await asOwner('PUT', `/v1/purchase-orders/${po.id}`, {
        ...body([line(v, 10, 7000)]),
        version: declined.json.version,
      });
      expect(edited.status, edited.text).toBe(200);
      const again = await submit(asOwner, { id: po.id, version: edited.json.version });
      expect(again.json.poNumber).toBe(sent.json.poNumber);
      expect(again.json.status).toBe('approved'); // R700 is below the threshold now
      expect(again.json.declineReason).toBeNull();
    });

    it('is only possible for an order waiting for approval', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      const early = await asManager('POST', `/v1/purchase-orders/${po.id}/decline`, {
        reason: 'x',
      });
      expect(early.status).toBe(409);
      await submit(asOwner, po);
      const late = await asManager('POST', `/v1/purchase-orders/${po.id}/decline`, { reason: 'x' });
      expect(late.status).toBe(409);
    });
  });

  describe('cancelling', () => {
    it('needs no reason for a draft, but one for an order that was sent', async () => {
      const v = await makeVariant();
      const d = await draft([line(v, 1, 1000)]);
      const cancelledDraft = await asOwner('POST', `/v1/purchase-orders/${d.id}/cancel`, {});
      expect(cancelledDraft.status, cancelledDraft.text).toBe(200);
      expect(cancelledDraft.json.status).toBe('cancelled');

      const sent = await draft([line(v, 1, 1000)]);
      await submit(asOwner, sent);
      expect((await asOwner('POST', `/v1/purchase-orders/${sent.id}/cancel`, {})).status).toBe(400);
      const cancelled = await asOwner('POST', `/v1/purchase-orders/${sent.id}/cancel`, {
        reason: 'Supplier closed',
      });
      expect(cancelled.status, cancelled.text).toBe(200);
      expect(cancelled.json).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Supplier closed',
      });
      expect(cancelled.json.poNumber).toMatch(/^PO-/); // the number stays on the record
      expect(cancelled.json.cancelledByName).toBeTruthy();
    });

    it('is final: a cancelled order cannot be edited, sent, approved or cancelled again', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      const cancelled = await asOwner('POST', `/v1/purchase-orders/${po.id}/cancel`, {});
      const edit = await asOwner('PUT', `/v1/purchase-orders/${po.id}`, {
        ...body([line(v, 2, 1000)]),
        version: cancelled.json.version,
      });
      expect(edit.status).toBe(409);
      expect((await submit(asOwner, { id: po.id, version: cancelled.json.version })).status).toBe(
        409,
      );
      expect((await asOwner('POST', `/v1/purchase-orders/${po.id}/approve`)).status).toBe(409);
      const again = await asOwner('POST', `/v1/purchase-orders/${po.id}/cancel`, {
        reason: 'again',
      });
      expect(again.status).toBe(409);
    });

    it('cannot edit an order that was sent', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      await submit(asOwner, po);
      const edit = await asOwner('PUT', `/v1/purchase-orders/${po.id}`, {
        ...body([line(v, 5, 1000)]),
        version: 1,
      });
      expect(edit.status).toBe(409);
      expect(edit.json.error.message).toMatch(/Only a draft/);
    });
  });

  describe('history is kept', () => {
    it('never changes or deletes what was sent, even for the backend', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 3, 1000)]);
      await submit(asOwner, po);
      const service = serviceClient(local);

      const lines = await service
        .from('purchase_order_lines')
        .update({ quantity: 99 })
        .eq('purchase_order_id', po.id);
      expect(lines.error).not.toBeNull();
      const dropLines = await service
        .from('purchase_order_lines')
        .delete()
        .eq('purchase_order_id', po.id);
      expect(dropLines.error).not.toBeNull();
      const addLine = await service.from('purchase_order_lines').insert({
        business_id: businessA,
        purchase_order_id: po.id,
        line_no: 9,
        variant_id: v,
        description: 'Sneaky',
        sku: 'X',
        unit: 'each',
        quantity: 1,
        unit_cost_cents: 1,
        line_total_cents: 1,
      });
      expect(addLine.error).not.toBeNull();
      const retotal = await service
        .from('purchase_orders')
        .update({ total_cents: 1 })
        .eq('id', po.id);
      expect(retotal.error).not.toBeNull();
      const renumber = await service
        .from('purchase_orders')
        .update({ po_number: 'PO-999999', po_seq: 999999 })
        .eq('id', po.id);
      expect(renumber.error).not.toBeNull();
      const del = await service.from('purchase_orders').delete().eq('id', po.id);
      expect(del.error).not.toBeNull();
    });

    it('does not let an approved order slip back to a draft, or a cancelled one reopen', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      await submit(asOwner, po); // approved at once
      const service = serviceClient(local);
      const back = await service
        .from('purchase_orders')
        .update({ status: 'draft' })
        .eq('id', po.id);
      expect(back.error).not.toBeNull();
      await asOwner('POST', `/v1/purchase-orders/${po.id}/cancel`, { reason: 'Changed our minds' });
      const reopen = await service
        .from('purchase_orders')
        .update({ status: 'approved' })
        .eq('id', po.id);
      expect(reopen.error).not.toBeNull();
    });

    it('is closed to a browser writing straight to the tables', async () => {
      const client = clientFor(local, owner.token);
      const insert = await client.from('purchase_orders').insert({
        business_id: businessA,
        branch_id: mainA,
        supplier_id: supplierId,
        created_by: owner.id,
      });
      expect(insert.error).not.toBeNull();
    });

    it('audits saving, submitting, approving, declining and cancelling', async () => {
      const { data, error } = await serviceClient(local)
        .from('audit_log')
        .select('action')
        .eq('business_id', businessA)
        .like('action', 'purchase_order.%');
      expect(error).toBeNull();
      const actions = new Set((data ?? []).map((r: any) => r.action));
      for (const expected of ['saved', 'submitted', 'approved', 'declined', 'cancelled']) {
        expect(actions.has(`purchase_order.${expected}`)).toBe(true);
      }
    });
  });

  describe('listing and finding orders', () => {
    it('filters by status, supplier and number, and counts the lines', async () => {
      const other = await makeSupplier(asOwner, 'Other Supplier Co');
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000), line(await makeVariant(), 2, 500)], asOwner, {
        supplierId: other,
      });
      const sent = await submit(asOwner, po);

      const bySupplier = await asOwner(
        'GET',
        `/v1/purchase-orders?branchId=${mainA}&supplierId=${other}`,
      );
      expect(bySupplier.json.items).toHaveLength(1);
      expect(bySupplier.json.items[0]).toMatchObject({
        id: po.id,
        lineCount: 2,
        status: 'approved',
      });
      expect(bySupplier.json.items[0].supplier.name).toBe('Other Supplier Co');

      const byNumber = await asOwner(
        'GET',
        `/v1/purchase-orders?branchId=${mainA}&query=${sent.json.poNumber}`,
      );
      expect(byNumber.json.items.map((p: any) => p.id)).toContain(po.id);
      const byStatus = await asOwner(
        'GET',
        `/v1/purchase-orders?branchId=${mainA}&status=approved&supplierId=${other}`,
      );
      expect(byStatus.json.total).toBe(1);
      const none = await asOwner(
        'GET',
        `/v1/purchase-orders?branchId=${mainA}&status=cancelled&supplierId=${other}`,
      );
      expect(none.json.total).toBe(0);
      const past = await asOwner('GET', `/v1/purchase-orders?branchId=${mainA}&page=999`);
      expect(past.json.items).toEqual([]);
      const bogus = await asOwner('GET', `/v1/purchase-orders?branchId=${mainA}&status=bogus`);
      expect(bogus.status).toBe(400);
    });
  });

  describe('who may see and do what', () => {
    it('keeps a cashier out of purchasing altogether', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      expect((await asCashier('GET', `/v1/purchase-orders?branchId=${mainA}`)).status).toBe(403);
      expect((await asCashier('GET', `/v1/purchase-orders/${po.id}`)).status).toBe(403);
      expect((await asCashier('POST', '/v1/purchase-orders', body([line(v, 1, 100)]))).status).toBe(
        403,
      );
      expect((await asCashier('POST', `/v1/purchase-orders/${po.id}/cancel`, {})).status).toBe(403);
      expect((await call('GET', `/v1/purchase-orders/${po.id}`)).status).toBe(401);
    });

    it('respects branch access and never crosses businesses', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      // A manager limited to the second branch cannot see, raise or act on the main branch's orders.
      expect((await asLimited('GET', `/v1/purchase-orders?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/purchase-orders/${po.id}`)).status).toBe(404);
      const create = await asLimited('POST', '/v1/purchase-orders', body([line(v, 1, 100)]));
      expect(create.status).toBeGreaterThanOrEqual(400);
      expect(create.status).toBeLessThan(500);
      const act = await asLimited('POST', `/v1/purchase-orders/${po.id}/cancel`, { reason: 'x' });
      expect(act.status).toBeGreaterThanOrEqual(400);
      expect(act.status).toBeLessThan(500);
      expect((await asOwner('GET', `/v1/purchase-orders/${po.id}`)).json.status).toBe('draft');

      // Another business sees nothing of it.
      const theirBranch = (await asRival('GET', '/v1/branches')).json[0].id;
      expect((await asRival('GET', `/v1/purchase-orders?branchId=${mainA}`)).status).toBe(404);
      expect((await asRival('GET', `/v1/purchase-orders/${po.id}`)).status).toBe(404);
      expect((await asRival('POST', `/v1/purchase-orders/${po.id}/approve`)).status).toBe(404);
      const cancelled = await asRival('POST', `/v1/purchase-orders/${po.id}/cancel`, {
        reason: 'x',
      });
      expect(cancelled.status).toBe(404);
      const crossed = await asRival('POST', '/v1/purchase-orders', {
        supplierId,
        branchId: theirBranch,
        lines: [line(v, 1, 1)],
      });
      expect(crossed.status).toBe(404);
      const forged = await call('GET', `/v1/purchase-orders/${po.id}`, {
        token: rival.token,
        business: businessA,
      });
      expect(forged.status).toBeGreaterThanOrEqual(400);
    });

    it('offers no way to delete a purchase order', async () => {
      const v = await makeVariant();
      const po = await draft([line(v, 1, 1000)]);
      const res = await asOwner('DELETE', `/v1/purchase-orders/${po.id}`, {});
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).not.toBe(500);
    });
  });
});
