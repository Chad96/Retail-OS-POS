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

/** Phase 6b: receiving goods, goods-received notes and cost history. */
describe('receiving goods', () => {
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

  async function makeVariant(costCents = 2000) {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: 9000,
      costPriceCents: costCents,
      trackStock: true,
    });
    expect(res.status, res.text).toBe(201);
    return res.json.variantId as string;
  }

  const levelOf = async (variantId: string, branchId = mainA) => {
    const res = await asOwner('GET', `/v1/stock?branchId=${branchId}&pageSize=100`);
    return (res.json.items.find((i: any) => i.variantId === variantId)?.quantity ?? 0) as number;
  };

  const costOf = async (variantId: string) => {
    const products = (await asOwner('GET', '/v1/products?pageSize=100')).json.items;
    const summary = products.find((p: any) => p.defaultVariant.id === variantId);
    return summary.defaultVariant.costPriceCents as number;
  };

  async function makeSupplier(name = unique('Supplier')) {
    const res = await asOwner('POST', '/v1/suppliers', { name });
    expect(res.status, res.text).toBe(201);
    return res.json.id as string;
  }

  /** An approved purchase order for the given lines: [variant, quantity, unit cost]. */
  async function approvedOrder(
    lines: Array<[string, number, number]>,
    forSupplier = supplierId,
    branchId = mainA,
  ) {
    const created = await asOwner('POST', '/v1/purchase-orders', {
      supplierId: forSupplier,
      branchId,
      lines: lines.map(([variantId, quantity, unitCostCents]) => ({
        variantId,
        quantity,
        unitCostCents,
      })),
    });
    expect(created.status, created.text).toBe(201);
    const sent = await asOwner('POST', `/v1/purchase-orders/${created.json.id}/submit`, {
      version: created.json.version,
    });
    expect(sent.status, sent.text).toBe(200);
    expect(sent.json.status).toBe('approved');
    return sent.json as any;
  }

  const count = (
    poId: string,
    lines: Array<Record<string, unknown>>,
    extra: Record<string, unknown> = {},
    who: As = asOwner,
  ) => who('POST', `/v1/purchase-orders/${poId}/receipts`, { lines, ...extra });
  const confirm = (who: As, note: { id: string; version: number }) =>
    who('POST', `/v1/receipts/${note.id}/confirm`, { version: note.version });

  /** Counts goods and confirms them in one go. */
  async function receive(
    poId: string,
    lines: Array<Record<string, unknown>>,
    extra: Record<string, unknown> = {},
  ) {
    const draft = await count(poId, lines, extra);
    expect(draft.status, draft.text).toBe(201);
    const done = await confirm(asOwner, draft.json);
    expect(done.status, done.text).toBe(200);
    return { draft: draft.json as any, done: done.json as any };
  }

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
      createTestUser(local, 'gr-owner'),
      createTestUser(local, 'gr-manager'),
      createTestUser(local, 'gr-cashier'),
      createTestUser(local, 'gr-rival'),
      createTestUser(local, 'gr-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Receiving Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Receiving Rival', branchName: 'Main', branchCode: 'MAIN' },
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
    supplierId = await makeSupplier('Cape Wholesalers');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('counting what arrived (a draft)', () => {
    it('saves a count with no number, prices it, and moves nothing', async () => {
      const v = await makeVariant(2000);
      const po = await approvedOrder([[v, 10, 4500]]);
      const draft = await count(po.id, [{ lineNo: 1, quantity: 4 }], {
        supplierInvoiceRef: 'INV-1001',
        supplierInvoiceTotalCents: 20700,
        note: 'Two boxes were damaged',
      });
      expect(draft.status, draft.text).toBe(201);
      // No unit cost given: it defaults to the order's cost. 4 x R45.00 = R180.00.
      expect(draft.json).toMatchObject({
        status: 'draft',
        grnNumber: null,
        version: 1,
        totalCostCents: 18000,
        lineCount: 1,
        supplierInvoiceRef: 'INV-1001',
        supplierInvoiceTotalCents: 20700,
        note: 'Two boxes were damaged',
        purchaseOrder: { id: po.id },
        supplier: { id: supplierId, name: 'Cape Wholesalers' },
        branch: { id: mainA, name: 'Main' },
      });
      expect(draft.json.lines[0]).toMatchObject({
        lineNo: 1,
        orderLineNo: 1,
        quantity: 4,
        orderedQuantity: 10,
        unitCostCents: 4500,
        lineTotalCents: 18000,
        updateCost: true,
      });
      // Nothing moved: not stock, not cost, not the order.
      expect(await levelOf(v)).toBe(0);
      expect(await costOf(v)).toBe(2000);
      expect((await asOwner('GET', `/v1/purchase-orders/${po.id}`)).json.status).toBe('approved');
    });

    it('can be edited by version, and discarded', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const draft = await count(po.id, [{ lineNo: 1, quantity: 2 }]);
      const edited = await asOwner('PUT', `/v1/receipts/${draft.json.id}`, {
        lines: [{ lineNo: 1, quantity: 5, unitCostCents: 1100 }],
        note: 'Recounted',
        version: draft.json.version,
      });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json).toMatchObject({ version: 2, totalCostCents: 5500, note: 'Recounted' });
      const stale = await asOwner('PUT', `/v1/receipts/${draft.json.id}`, {
        lines: [{ lineNo: 1, quantity: 1 }],
        version: 1,
      });
      expect(stale.status).toBe(409);
      expect(stale.json.error.message).toMatch(/Someone else changed/);

      const discarded = await asOwner('POST', `/v1/receipts/${draft.json.id}/discard`);
      expect(discarded.status, discarded.text).toBe(200);
      expect(discarded.json.status).toBe('discarded');
      expect((await confirm(asOwner, { id: draft.json.id, version: 2 })).status).toBe(409);
      expect((await asOwner('POST', `/v1/receipts/${draft.json.id}/discard`)).status).toBe(409);
      expect(await levelOf(v)).toBe(0);
    });

    it('refuses to count against an order that is not approved', async () => {
      const v = await makeVariant();
      const draftOrder = await asOwner('POST', '/v1/purchase-orders', {
        supplierId,
        branchId: mainA,
        lines: [{ variantId: v, quantity: 1, unitCostCents: 100 }],
      });
      expect((await count(draftOrder.json.id, [{ lineNo: 1, quantity: 1 }])).status).toBe(409);
      const cancelled = await approvedOrder([[v, 1, 100]]);
      await asOwner('POST', `/v1/purchase-orders/${cancelled.id}/cancel`, {
        reason: 'Changed mind',
      });
      expect((await count(cancelled.id, [{ lineNo: 1, quantity: 1 }])).status).toBe(409);
      expect(
        (await count('00000000-0000-0000-0000-000000000000', [{ lineNo: 1, quantity: 1 }])).status,
      ).toBe(404);
    });

    it('refuses more than was ordered, and says how much can still come', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const over = await count(po.id, [{ lineNo: 1, quantity: 11 }]);
      expect(over.status).toBe(409);
      expect(over.json.error.message).toMatch(/Only 10 of .* can still be received/);
      expect((await count(po.id, [{ lineNo: 1, quantity: 10 }])).status).toBe(201);
    });

    it('does not accept totals, numbers, status or other unknown fields', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      for (const extra of [
        { grnNumber: 'GRN-000001' },
        { status: 'confirmed' },
        { totalCostCents: 1 },
        { createdBy: manager.id },
      ]) {
        expect((await count(po.id, [{ lineNo: 1, quantity: 1 }], extra)).status).toBe(400);
      }
      const lineTotal = await count(po.id, [{ lineNo: 1, quantity: 1, lineTotalCents: 1 }]);
      expect(lineTotal.status).toBe(400);
    });

    it('rejects empty, repeated and malformed lines, and dates and text that are not valid', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const post = (lines: unknown[], extra: Record<string, unknown> = {}) =>
        count(po.id, lines as Array<Record<string, unknown>>, extra);
      expect((await post([])).status).toBe(400);
      expect(
        (
          await post([
            { lineNo: 1, quantity: 1 },
            { lineNo: 1, quantity: 2 },
          ])
        ).status,
      ).toBe(400);
      expect((await post([{ lineNo: 1, quantity: 0 }])).status).toBe(400);
      expect((await post([{ lineNo: 1, quantity: -1 }])).status).toBe(400);
      expect((await post([{ lineNo: 1, quantity: 0.0005 }])).status).toBe(400);
      expect((await post([{ lineNo: 1, quantity: 1, unitCostCents: -1 }])).status).toBe(400);
      expect((await post([{ lineNo: 1, quantity: 1, unitCostCents: 10.5 }])).status).toBe(400);
      expect((await post([{ lineNo: 1, quantity: 1, updateCost: 'yes' }])).status).toBe(400);
      expect((await post([{ lineNo: 9, quantity: 1 }])).status).toBe(404);
      expect((await post([{ lineNo: 1, quantity: 1 }], { receivedOn: '2026-13-45' })).status).toBe(
        400,
      );
      expect((await post([{ lineNo: 1, quantity: 1 }], { receivedOn: '2999-01-01' })).status).toBe(
        400,
      );
      const longRef = await post([{ lineNo: 1, quantity: 1 }], {
        supplierInvoiceRef: 'x'.repeat(61),
      });
      expect(longRef.status).toBe(400);
      const negative = await post([{ lineNo: 1, quantity: 1 }], { supplierInvoiceTotalCents: -1 });
      expect(negative.status).toBe(400);
    });

    it('accepts a free item (zero cost)', async () => {
      const v = await makeVariant(500);
      const po = await approvedOrder([[v, 5, 0]]);
      const draft = await count(po.id, [{ lineNo: 1, quantity: 5 }]);
      expect(draft.status, draft.text).toBe(201);
      expect(draft.json.totalCostCents).toBe(0);
    });
  });

  describe('confirming: the moment stock moves', () => {
    it('puts the goods into stock at the order branch, numbers the note and finishes the order', async () => {
      const a = await makeVariant();
      const b = await makeVariant();
      const po = await approvedOrder([
        [a, 10, 4500],
        [b, 2.5, 1999],
      ]);
      const { draft, done } = await receive(po.id, [
        { lineNo: 1, quantity: 10 },
        { lineNo: 2, quantity: 2.5 },
      ]);
      expect(done.grnNumber).toMatch(/^GRN-\d{6}$/);
      expect(done).toMatchObject({ orderStatus: 'received', linesReceived: 2 });

      expect(await levelOf(a)).toBe(10);
      expect(await levelOf(b)).toBe(2.5);

      // The ledger has a 'purchase_receipt' movement per line, tied to the note.
      const { data } = await serviceClient(local)
        .from('stock_movements')
        .select('variant_id, quantity_delta, reason, source_type, note, branch_id')
        .eq('source_id', draft.id);
      expect(data).toHaveLength(2);
      for (const row of data ?? []) {
        expect(row).toMatchObject({
          reason: 'purchase_receipt',
          source_type: 'goods_receipt',
          note: done.grnNumber,
          branch_id: mainA,
        });
      }
      expect(new Set((data ?? []).map((r: any) => r.variant_id))).toEqual(new Set([a, b]));

      const note = await asOwner('GET', `/v1/receipts/${draft.id}`);
      expect(note.json).toMatchObject({ status: 'confirmed', grnNumber: done.grnNumber });
      expect(note.json.confirmedByName).toBeTruthy();
      const order = await asOwner('GET', `/v1/purchase-orders/${po.id}`);
      expect(order.json.status).toBe('received');
      expect(order.json.lines.map((l: any) => l.receivedQuantity)).toEqual([10, 2.5]);
    });

    it('takes numbers in order, with none burned by drafts or discards', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 30, 100]]);
      await count(po.id, [{ lineNo: 1, quantity: 1 }]); // an abandoned draft
      const discarded = await count(po.id, [{ lineNo: 1, quantity: 1 }]);
      await asOwner('POST', `/v1/receipts/${discarded.json.id}/discard`);
      const first = await receive(po.id, [{ lineNo: 1, quantity: 5 }]);
      const second = await receive(po.id, [{ lineNo: 1, quantity: 5 }]);
      expect(Number(second.done.grnNumber.slice(4))).toBe(
        Number(first.done.grnNumber.slice(4)) + 1,
      );
    });

    it('cannot be confirmed twice, edited afterwards, or confirmed from a stale version', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 100]]);
      const draft = await count(po.id, [{ lineNo: 1, quantity: 3 }]);
      const stale = await confirm(asOwner, { id: draft.json.id, version: 99 });
      expect(stale.status).toBe(409);
      expect((await asOwner('POST', `/v1/receipts/${draft.json.id}/confirm`, {})).status).toBe(400);
      expect((await confirm(asOwner, draft.json)).status).toBe(200);
      expect((await confirm(asOwner, draft.json)).status).toBe(409);
      const edit = await asOwner('PUT', `/v1/receipts/${draft.json.id}`, {
        lines: [{ lineNo: 1, quantity: 9 }],
        version: 1,
      });
      expect(edit.status).toBe(409);
      expect(await levelOf(v)).toBe(3);
    });
  });

  describe('partial deliveries', () => {
    it('keeps an order open until everything has arrived', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const first = await receive(po.id, [{ lineNo: 1, quantity: 4 }]);
      expect(first.done.orderStatus).toBe('partially_received');
      let order = await asOwner('GET', `/v1/purchase-orders/${po.id}`);
      expect(order.json.status).toBe('partially_received');
      expect(order.json.lines[0].receivedQuantity).toBe(4);
      expect(await levelOf(v)).toBe(4);

      // Only 6 can still come.
      const tooMany = await count(po.id, [{ lineNo: 1, quantity: 7 }]);
      expect(tooMany.status).toBe(409);
      expect(tooMany.json.error.message).toMatch(/Only 6 of/);

      const second = await receive(po.id, [{ lineNo: 1, quantity: 6 }]);
      expect(second.done.orderStatus).toBe('received');
      order = await asOwner('GET', `/v1/purchase-orders/${po.id}`);
      expect(order.json.status).toBe('received');
      expect(await levelOf(v)).toBe(10);

      // A finished order takes no more goods.
      expect((await count(po.id, [{ lineNo: 1, quantity: 1 }])).status).toBe(409);
    });

    it('lists the notes against an order, and each branch’s notes', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const { done, draft } = await receive(po.id, [{ lineNo: 1, quantity: 2 }]);
      await count(po.id, [{ lineNo: 1, quantity: 1 }]);
      const forOrder = await asOwner('GET', `/v1/purchase-orders/${po.id}/receipts`);
      expect(forOrder.json).toHaveLength(2);
      expect(forOrder.json.map((n: any) => n.status)).toEqual(['confirmed', 'draft']);
      expect(forOrder.json[0]).toMatchObject({ id: draft.id, grnNumber: done.grnNumber });
      const confirmed = await asOwner('GET', `/v1/receipts?branchId=${mainA}&status=confirmed`);
      expect(confirmed.json.items.map((n: any) => n.id)).toContain(draft.id);
      expect((await asOwner('GET', `/v1/receipts?branchId=${mainA}&status=bogus`)).status).toBe(
        400,
      );
    });

    it('lets only one of two counts that would over-receive be confirmed, even at the same moment', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      // Each count alone is fine (10 can still come), but together they would be 12.
      const a = await count(po.id, [{ lineNo: 1, quantity: 6 }]);
      const b = await count(po.id, [{ lineNo: 1, quantity: 6 }]);
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      const results = await Promise.all([confirm(asOwner, a.json), confirm(asManager, b.json)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const refused = results.find((r) => r.status === 409)!;
      expect(refused.json.error.message).toMatch(/Only 4 of/);
      expect(await levelOf(v)).toBe(6);
    });
  });

  describe('cost prices and their history', () => {
    it('can set the product cost to what this delivery cost, and records the change', async () => {
      const v = await makeVariant(2000);
      const po = await approvedOrder([[v, 10, 4500]]);
      const { draft, done } = await receive(po.id, [
        { lineNo: 1, quantity: 10, unitCostCents: 4700 },
      ]);
      expect(done.costsUpdated).toBe(1);
      expect(await costOf(v)).toBe(4700);

      const history = await asOwner('GET', `/v1/variants/${v}/cost-history`);
      expect(history.status, history.text).toBe(200);
      // Newest first: this delivery, then the cost the product started with.
      expect(history.json.items[0]).toMatchObject({
        source: 'purchase',
        oldCostCents: 2000,
        newCostCents: 4700,
        goodsReceipt: { id: draft.id, grnNumber: done.grnNumber },
      });
      expect(history.json.items[0].changedByName).toBeTruthy();
      expect(history.json.items[1]).toMatchObject({
        source: 'initial',
        oldCostCents: null,
        newCostCents: 2000,
      });
    });

    it('leaves the cost alone when the line says so, and records nothing when it did not change', async () => {
      const keep = await makeVariant(2000);
      const poKeep = await approvedOrder([[keep, 5, 4500]]);
      const kept = await receive(poKeep.id, [{ lineNo: 1, quantity: 5, updateCost: false }]);
      expect(kept.done.costsUpdated).toBe(0);
      expect(await costOf(keep)).toBe(2000);

      const same = await makeVariant(4500);
      const poSame = await approvedOrder([[same, 5, 4500]]);
      const unchanged = await receive(poSame.id, [{ lineNo: 1, quantity: 5 }]);
      expect(unchanged.done.costsUpdated).toBe(0);
      const history = await asOwner('GET', `/v1/variants/${same}/cost-history`);
      expect(history.json.items).toHaveLength(1); // only where it began
    });

    it('records a manual edit with who made it, and the first cost of a new product', async () => {
      const v = await makeVariant(1000);
      const products = (await asOwner('GET', '/v1/products?pageSize=100')).json.items;
      const edit = await asManager('PATCH', `/v1/variants/${v}`, { costPriceCents: 1300 });
      expect(edit.status, edit.text).toBeLessThan(300);
      expect(products.some((p: any) => p.defaultVariant.id === v)).toBe(true);

      const history = await asOwner('GET', `/v1/variants/${v}/cost-history`);
      expect(history.json.total).toBe(2);
      expect(history.json.items[0]).toMatchObject({
        source: 'manual',
        oldCostCents: 1000,
        newCostCents: 1300,
        goodsReceipt: null,
      });
      expect(history.json.items[0].changedByName).toBeTruthy();
      expect(history.json.items[1]).toMatchObject({ source: 'initial', newCostCents: 1000 });
      expect(history.json.items[1].changedByName).toBeTruthy();
    });

    it('is visible only to people who may see costs, and never across businesses', async () => {
      const v = await makeVariant();
      expect((await asCashier('GET', `/v1/variants/${v}/cost-history`)).status).toBe(403);
      expect((await asRival('GET', `/v1/variants/${v}/cost-history`)).status).toBe(404);
      expect(
        (await asOwner('GET', '/v1/variants/00000000-0000-0000-0000-000000000000/cost-history'))
          .status,
      ).toBe(404);
      expect((await call('GET', `/v1/variants/${v}/cost-history`)).status).toBe(401);
      expect((await asOwner('GET', `/v1/variants/${v}/cost-history?pageSize=0`)).status).toBe(400);
    });
  });

  describe('supplier invoices', () => {
    it('cannot be received twice for one supplier, ignoring case, but can for another supplier', async () => {
      const v = await makeVariant();
      const po1 = await approvedOrder([[v, 10, 1000]]);
      const po2 = await approvedOrder([[v, 10, 1000]]);
      const other = await makeSupplier('Other Traders');
      const po3 = await approvedOrder([[v, 10, 1000]], other);

      const first = await receive(po1.id, [{ lineNo: 1, quantity: 2 }], {
        supplierInvoiceRef: 'INV-77',
      });
      const again = await count(po2.id, [{ lineNo: 1, quantity: 2 }], {
        supplierInvoiceRef: 'inv-77',
      });
      expect(again.status).toBe(409);
      expect(again.json.error.message).toMatch(
        new RegExp(`already received \\(${first.done.grnNumber}\\)`),
      );
      // Another supplier may well have the same invoice number.
      expect(
        (await count(po3.id, [{ lineNo: 1, quantity: 2 }], { supplierInvoiceRef: 'INV-77' }))
          .status,
      ).toBe(201);
    });

    it('is still caught when two notes with the same invoice were counted before either was confirmed', async () => {
      const v = await makeVariant();
      const po1 = await approvedOrder([[v, 10, 1000]]);
      const po2 = await approvedOrder([[v, 10, 1000]]);
      const a = await count(po1.id, [{ lineNo: 1, quantity: 2 }], { supplierInvoiceRef: 'DUP-1' });
      const b = await count(po2.id, [{ lineNo: 1, quantity: 2 }], { supplierInvoiceRef: 'DUP-1' });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect((await confirm(asOwner, a.json)).status).toBe(200);
      const second = await confirm(asOwner, b.json);
      expect(second.status).toBe(409);
      expect(second.json.error.message).toMatch(/already received/);
      // The refused note moved nothing.
      expect(await levelOf(v)).toBe(2);
    });
  });

  describe('closing and cancelling orders', () => {
    it('closes a part-received order, with a reason, when the rest is not coming', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      expect(
        (await asOwner('POST', `/v1/purchase-orders/${po.id}/close`, { reason: 'x' })).status,
      ).toBe(409);
      await receive(po.id, [{ lineNo: 1, quantity: 4 }]);
      expect((await asOwner('POST', `/v1/purchase-orders/${po.id}/close`, {})).status).toBe(400);
      expect(
        (await asCashier('POST', `/v1/purchase-orders/${po.id}/close`, { reason: 'x' })).status,
      ).toBe(403);
      const closed = await asOwner('POST', `/v1/purchase-orders/${po.id}/close`, {
        reason: 'Supplier is out of stock',
      });
      expect(closed.status, closed.text).toBe(200);
      expect(closed.json).toMatchObject({
        status: 'closed',
        closeReason: 'Supplier is out of stock',
      });
      expect(closed.json.closedByName).toBeTruthy();
      // Closed is final: nothing more arrives, and it cannot be closed again.
      expect((await count(po.id, [{ lineNo: 1, quantity: 1 }])).status).toBe(409);
      expect(
        (await asOwner('POST', `/v1/purchase-orders/${po.id}/close`, { reason: 'again' })).status,
      ).toBe(409);
      expect(await levelOf(v)).toBe(4);
    });

    it('cannot be cancelled once goods have arrived, but can be before', async () => {
      const v = await makeVariant();
      const fresh = await approvedOrder([[v, 10, 1000]]);
      const part = await approvedOrder([[v, 10, 1000]]);
      const full = await approvedOrder([[v, 2, 1000]]);
      await receive(part.id, [{ lineNo: 1, quantity: 1 }]);
      await receive(full.id, [{ lineNo: 1, quantity: 2 }]);

      for (const po of [part, full]) {
        const refused = await asOwner('POST', `/v1/purchase-orders/${po.id}/cancel`, {
          reason: 'Oops',
        });
        expect(refused.status).toBe(409);
        expect(refused.json.error.message).toMatch(/already been received/);
      }
      expect(
        (await asOwner('POST', `/v1/purchase-orders/${fresh.id}/cancel`, { reason: 'Not needed' }))
          .status,
      ).toBe(200);
    });
  });

  describe('history is kept', () => {
    it('never changes or deletes a confirmed note or its lines, even for the backend', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const { draft } = await receive(po.id, [{ lineNo: 1, quantity: 3 }], {
        supplierInvoiceRef: 'INV-IM',
      });
      const service = serviceClient(local);

      const note = await service
        .from('goods_receipts')
        .update({ total_cost_cents: 1 })
        .eq('id', draft.id);
      expect(note.error).not.toBeNull();
      const renumber = await service
        .from('goods_receipts')
        .update({ grn_number: 'GRN-999999', grn_seq: 999999 })
        .eq('id', draft.id);
      expect(renumber.error).not.toBeNull();
      const del = await service.from('goods_receipts').delete().eq('id', draft.id);
      expect(del.error).not.toBeNull();
      const line = await service
        .from('goods_receipt_lines')
        .update({ quantity: 99 })
        .eq('goods_receipt_id', draft.id);
      expect(line.error).not.toBeNull();
      const dropLine = await service
        .from('goods_receipt_lines')
        .delete()
        .eq('goods_receipt_id', draft.id);
      expect(dropLine.error).not.toBeNull();
      const addLine = await service.from('goods_receipt_lines').insert({
        business_id: businessA,
        goods_receipt_id: draft.id,
        line_no: 9,
        purchase_order_line_id: (
          await serviceClient(local)
            .from('purchase_order_lines')
            .select('id')
            .eq('purchase_order_id', po.id)
            .single()
        ).data?.id,
        variant_id: v,
        description: 'Sneaky',
        sku: 'X',
        unit: 'each',
        quantity: 1,
        unit_cost_cents: 1,
        line_total_cents: 1,
      });
      expect(addLine.error).not.toBeNull();
    });

    it('never changes or deletes cost history, and never lets a finished order move on', async () => {
      const v = await makeVariant(1000);
      const po = await approvedOrder([[v, 2, 1500]]);
      await receive(po.id, [{ lineNo: 1, quantity: 2 }]);
      const service = serviceClient(local);
      const rewrite = await service
        .from('variant_cost_history')
        .update({ new_cost_cents: 1 })
        .eq('variant_id', v);
      expect(rewrite.error).not.toBeNull();
      const wipe = await service.from('variant_cost_history').delete().eq('variant_id', v);
      expect(wipe.error).not.toBeNull();

      const back = await service
        .from('purchase_orders')
        .update({ status: 'approved' })
        .eq('id', po.id);
      expect(back.error).not.toBeNull();
      const cancel = await service
        .from('purchase_orders')
        .update({ status: 'cancelled' })
        .eq('id', po.id);
      expect(cancel.error).not.toBeNull();
    });

    it('is closed to a browser writing straight to the tables', async () => {
      const client = clientFor(local, owner.token);
      const note = await client.from('goods_receipts').insert({
        business_id: businessA,
        branch_id: mainA,
        purchase_order_id: '00000000-0000-0000-0000-000000000000',
        supplier_id: supplierId,
        created_by: owner.id,
      });
      expect(note.error).not.toBeNull();
      const history = await client.from('variant_cost_history').insert({
        business_id: businessA,
        variant_id: '00000000-0000-0000-0000-000000000000',
        new_cost_cents: 1,
        source: 'manual',
      });
      expect(history.error).not.toBeNull();
    });

    it('audits counting, confirming, discarding and closing', async () => {
      const { data, error } = await serviceClient(local)
        .from('audit_log')
        .select('action')
        .eq('business_id', businessA)
        .or('action.like.goods_receipt.%,action.eq.purchase_order.closed');
      expect(error).toBeNull();
      const actions = new Set((data ?? []).map((r: any) => r.action));
      for (const expected of [
        'goods_receipt.saved',
        'goods_receipt.confirmed',
        'goods_receipt.discarded',
        'purchase_order.closed',
      ]) {
        expect(actions.has(expected)).toBe(true);
      }
    });
  });

  describe('what was bought of a product', () => {
    it('lists confirmed deliveries with the supplier and cost, and never a draft', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1500]]);
      const { done } = await receive(po.id, [{ lineNo: 1, quantity: 4 }]);
      await count(po.id, [{ lineNo: 1, quantity: 2 }]); // a draft: not a purchase yet
      const history = await asOwner('GET', `/v1/variants/${v}/purchases`);
      expect(history.status, history.text).toBe(200);
      expect(history.json.total).toBe(1);
      expect(history.json.items[0]).toMatchObject({
        grnNumber: done.grnNumber,
        quantity: 4,
        unitCostCents: 1500,
        poNumber: po.poNumber,
        supplier: { id: supplierId, name: 'Cape Wholesalers' },
      });
      expect((await asCashier('GET', `/v1/variants/${v}/purchases`)).status).toBe(403);
      expect((await asRival('GET', `/v1/variants/${v}/purchases`)).status).toBe(404);
    });
  });

  describe('who may receive, and where', () => {
    it('keeps a cashier out of receiving altogether', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const draft = await count(po.id, [{ lineNo: 1, quantity: 1 }]);
      expect((await count(po.id, [{ lineNo: 1, quantity: 1 }], {}, asCashier)).status).toBe(403);
      expect((await asCashier('GET', `/v1/receipts/${draft.json.id}`)).status).toBe(403);
      expect((await asCashier('GET', `/v1/receipts?branchId=${mainA}`)).status).toBe(403);
      expect((await confirm(asCashier, draft.json)).status).toBe(403);
      expect((await asCashier('POST', `/v1/receipts/${draft.json.id}/discard`)).status).toBe(403);
      expect((await call('GET', `/v1/receipts/${draft.json.id}`)).status).toBe(401);
    });

    it('respects branch access and never crosses businesses', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 10, 1000]]);
      const draft = await count(po.id, [{ lineNo: 1, quantity: 1 }]);
      // A manager limited to the second branch cannot see or act on the main branch's notes.
      expect((await asLimited('GET', `/v1/receipts?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/receipts/${draft.json.id}`)).status).toBe(404);
      const byLimited = await count(po.id, [{ lineNo: 1, quantity: 1 }], {}, asLimited);
      expect(byLimited.status).toBeGreaterThanOrEqual(400);
      expect(byLimited.status).toBeLessThan(500);
      const confirmedByLimited = await confirm(asLimited, draft.json);
      expect(confirmedByLimited.status).toBeGreaterThanOrEqual(400);
      expect(confirmedByLimited.status).toBeLessThan(500);
      expect(await levelOf(v)).toBe(0);

      // Another business sees nothing of it.
      expect((await asRival('GET', `/v1/receipts/${draft.json.id}`)).status).toBe(404);
      expect(
        (await asRival('POST', `/v1/receipts/${draft.json.id}/confirm`, { version: 1 })).status,
      ).toBe(404);
      expect((await asRival('POST', `/v1/receipts/${draft.json.id}/discard`)).status).toBe(404);
      expect((await asRival('GET', `/v1/receipts?branchId=${mainA}`)).status).toBe(404);
      const forged = await call('GET', `/v1/receipts/${draft.json.id}`, {
        token: rival.token,
        business: businessA,
      });
      expect(forged.status).toBeGreaterThanOrEqual(400);
    });

    it('receives at the branch the order was for, not wherever the person is', async () => {
      const v = await makeVariant();
      const po = await approvedOrder([[v, 5, 1000]], supplierId, shopA);
      const { draft } = await receive(po.id, [{ lineNo: 1, quantity: 5 }]);
      expect(draft.branch).toMatchObject({ id: shopA, name: 'Shop two' });
      expect(await levelOf(v, shopA)).toBe(5);
      expect(await levelOf(v, mainA)).toBe(0);
    });
  });
});
