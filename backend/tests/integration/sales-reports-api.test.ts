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

/** Phase 8a: sales reports. */
describe('sales reports', () => {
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

  const key = (prefix: string) =>
    unique(prefix)
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .padEnd(10, '0');

  const sell = (
    who: As,
    branchId: string,
    variantId: string,
    quantity = 2,
    payment: unknown = { method: 'cash', tenderedCents: quantity * 5000 },
  ) =>
    who('POST', '/v1/sales', {
      branchId,
      idempotencyKey: key('key'),
      items: [{ variantId, quantity }],
      payments: [payment],
    });

  const refund = async (
    branchId: string,
    saleId: string,
    quantity: number,
    restock = true,
    payments: unknown[] = [{ method: 'cash' }],
  ) => {
    const detail = (await asOwner('GET', `/v1/sales/${saleId}`)).json;
    return asOwner('POST', `/v1/sales/${saleId}/refunds`, {
      branchId,
      idempotencyKey: key('rf'),
      reason: 'Faulty',
      items: [{ lineNo: detail.items[0].lineNo, quantity, restock }],
      payments,
    });
  };

  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
  const report = (who: As, branchId: string | null) =>
    who(
      'GET',
      `/v1/reports/sales?from=${today()}&to=${today()}${branchId ? `&branchId=${branchId}` : ''}`,
    );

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
      createTestUser(local, 'sr-owner'),
      createTestUser(local, 'sr-manager'),
      createTestUser(local, 'sr-cashier'),
      createTestUser(local, 'sr-rival'),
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

  describe('the figures', () => {
    it('works out sales, refunds, VAT, cost and profit from the records', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const sale = await sell(asCashier, branch, v, 2); // R100.00 incl VAT
      expect(sale.status, sale.text).toBe(201);
      expect((await refund(branch, sale.json.saleId, 1)).status).toBe(201); // R50.00 back, restocked

      const res = await report(asOwner, branch);
      expect(res.status, res.text).toBe(200);
      expect(res.json.totals).toMatchObject({
        salesCount: 1,
        refundCount: 1,
        grossSalesCents: 10000,
        refundsCents: 5000,
        netSalesCents: 5000,
        vatCents: 652,
        netExVatCents: 4348,
        unitsSold: 1,
        cogsCents: 2000, // one unit net, at the cost recorded when it was sold
        grossProfitCents: 2348,
        marginBps: 5400,
        zeroCostLines: 0,
        averageSaleCents: 10000,
      });
    });

    it('keeps the cost of refunded damaged goods as a loss', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const sale = await sell(asOwner, branch, v, 2);
      expect((await refund(branch, sale.json.saleId, 1, false)).status).toBe(201);
      const res = await report(asOwner, branch);
      expect(res.json.totals).toMatchObject({
        netExVatCents: 4348,
        cogsCents: 4000, // both units' cost: the damaged one is not reversed
        grossProfitCents: 348,
      });
    });

    it('keeps cash rounding and discounts as their own lines', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const sale = await asOwner('POST', '/v1/sales', {
        branchId: branch,
        idempotencyKey: key('d'),
        items: [{ variantId: v, quantity: 3 }],
        discount: { type: 'amount', value: 1001, reason: 'Loyal' },
        payments: [{ method: 'cash', tenderedCents: 20000 }],
      });
      expect(sale.status, sale.text).toBe(201);
      const res = await report(asOwner, branch);
      // R150.00 - R10.01 = R139.99; cash is rounded to R140.00 (a separate line).
      expect(res.json.totals).toMatchObject({
        grossSalesCents: 13999,
        discountsCents: 1001,
        cashRoundingCents: 1,
        netSalesCents: 13999,
      });
    });

    it('splits money by payment method, net of refunds paid back', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const cashSale = await sell(asOwner, branch, v, 2);
      const cardSale = await sell(asOwner, branch, v, 1, {
        method: 'card',
        amountCents: 5000,
        reference: 'AUTH123',
      });
      expect(cardSale.status, cardSale.text).toBe(201);
      expect((await refund(branch, cashSale.json.saleId, 1)).status).toBe(201);
      const res = await report(asOwner, branch);
      const by = Object.fromEntries(res.json.byPayment.map((p: any) => [p.method, p]));
      expect(by.cash).toMatchObject({ receivedCents: 10000, refundedCents: 5000, netCents: 5000 });
      expect(by.card).toMatchObject({ receivedCents: 5000, refundedCents: 0, netCents: 5000 });
    });

    it('breaks sales down by category, employee and branch', async () => {
      const branch = await freshBranch();
      const category = await asOwner('POST', '/v1/categories', { name: unique('Drinks') });
      expect(category.status, category.text).toBe(201);
      const v = await makeVariant(branch, { categoryId: category.json.id });
      const plain = await makeVariant(branch);
      await sell(asCashier, branch, v, 2);
      await sell(asManager, branch, plain, 1);
      const res = await report(asOwner, branch);
      const cat = res.json.byCategory.find((c: any) => c.categoryId === category.json.id);
      expect(cat).toMatchObject({
        units: 2,
        netSalesCents: 10000,
        netExVatCents: 8696,
        grossProfitCents: 4696,
      });
      expect(res.json.byCategory.find((c: any) => c.categoryId === null)).toMatchObject({
        name: 'Uncategorised',
        netSalesCents: 5000,
      });
      const people = Object.fromEntries(res.json.byEmployee.map((e: any) => [e.userId, e]));
      expect(people[cashier.id]).toMatchObject({ salesCount: 1, netSalesCents: 10000 });
      expect(people[manager.id]).toMatchObject({ salesCount: 1, netSalesCents: 5000 });
      expect(res.json.byBranch).toHaveLength(1);
      expect(res.json.byBranch[0]).toMatchObject({
        branchId: branch,
        salesCount: 2,
        netSalesCents: 15000,
      });
    });

    it('ranks the best sellers, and lists items that did not sell as the slowest', async () => {
      const branch = await freshBranch();
      const busy = await makeVariant(branch);
      const quiet = await makeVariant(branch);
      await sell(asOwner, branch, busy, 5);
      await sell(asOwner, branch, quiet, 1);
      const idle = await makeVariant(branch);
      const res = await report(asOwner, branch);
      const best = res.json.bestProducts.map((p: any) => p.variantId);
      expect(best.indexOf(busy)).toBeGreaterThanOrEqual(0);
      expect(best.indexOf(busy)).toBeLessThan(best.indexOf(quiet));
      expect(best).not.toContain(idle);
      expect(res.json.slowProducts.map((p: any) => p.variantId)).toContain(idle);
    });

    it('fills days with no sales, and groups by week and month adding up to the same total', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      await sell(asOwner, branch, v, 2);
      const first = `${today().slice(0, 8)}01`;
      const url = (group: string) =>
        asOwner(
          'GET',
          `/v1/reports/sales?from=${first}&to=${today()}&branchId=${branch}&group=${group}`,
        );
      const days = await url('day');
      expect(days.json.series).toHaveLength(Number(today().slice(8, 10)));
      expect(days.json.series[days.json.series.length - 1]).toMatchObject({
        netSalesCents: 10000,
        salesCount: 1,
      });
      expect(days.json.series[0]).toMatchObject({ start: first });
      const weeks = await url('week');
      const months = await url('month');
      for (const r of [days, weeks, months]) {
        expect(r.json.series.reduce((sum: number, p: any) => sum + p.netSalesCents, 0)).toBe(10000);
      }
      expect(months.json.series).toHaveLength(1);
      expect(months.json.series[0].start).toBe(first);
    });
  });

  describe('who sees what', () => {
    it('is for owners and managers: a cashier is refused, and nothing is public', async () => {
      const branch = await freshBranch();
      expect((await report(asCashier, branch)).status).toBe(403);
      expect((await report(asManager, branch)).status).toBe(200);
      const anonymous = await app.inject({
        method: 'GET',
        url: `/v1/reports/sales?from=${today()}&to=${today()}`,
      });
      expect(anonymous.statusCode).toBe(401);
    });

    it('hides cost and profit from someone without reports.view_costs', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      await sell(asOwner, branch, v, 2);
      const viewer = await createTestUser(local, 'sr-viewer');
      await invite(viewer, await noCostRole(), null);
      const asViewer = as(
        () => viewer,
        () => businessA,
      );
      const res = await report(asViewer, branch);
      expect(res.status, res.text).toBe(200);
      expect(res.json.canSeeCosts).toBe(false);
      expect(res.json.totals).toMatchObject({
        cogsCents: null,
        grossProfitCents: null,
        marginBps: null,
        zeroCostLines: null,
      });
      expect(res.json.totals.netExVatCents).toBe(8696);
      expect(res.json.series.every((p: any) => p.grossProfitCents === null)).toBe(true);
      expect(res.json.bestProducts.every((p: any) => p.grossProfitCents === null)).toBe(true);
      const csv = await app.inject({
        method: 'GET',
        url: `/v1/reports/sales/export?section=summary&from=${today()}&to=${today()}&branchId=${branch}`,
        headers: { authorization: `Bearer ${viewer.token}`, 'x-business-id': businessA },
      });
      expect(csv.statusCode).toBe(200);
      expect(csv.body).not.toMatch(/profit|Cost of goods/i);
    });

    it('limits a branch-restricted manager to their own branches', async () => {
      const mine = await freshBranch();
      const theirs = await freshBranch();
      await sell(asOwner, mine, await makeVariant(mine), 1);
      await sell(asOwner, theirs, await makeVariant(theirs), 1);
      limited = await createTestUser(local, 'sr-limited');
      await invite(limited, roles.manager!, [mine]);
      const asLimited = as(
        () => limited,
        () => businessA,
      );
      expect((await report(asLimited, theirs)).status).toBe(403);
      expect((await report(asLimited, mine)).status).toBe(200);
      const all = await report(asLimited, null);
      expect(all.json.byBranch.map((b: any) => b.branchId)).toEqual([mine]);
    });

    it('keeps another business out', async () => {
      const branch = await freshBranch();
      expect((await report(asRival, branch)).status).toBe(404);
      const rivalAll = await report(asRival, null);
      expect(rivalAll.status).toBe(200);
      expect(rivalAll.json.totals.salesCount).toBe(0);
      expect(rivalAll.json.byBranch.map((b: any) => b.branchId)).not.toContain(branch);
    });
  });

  describe('asking for a report', () => {
    it('validates the dates and the grouping', async () => {
      const get = (q: string) => asOwner('GET', `/v1/reports/sales?${q}`);
      expect((await get('from=2026-02-01&to=2026-01-01')).status).toBe(400);
      expect((await get('from=2026-13-01&to=2026-14-01')).status).toBe(400);
      expect((await get('from=2026-01-01')).status).toBe(400);
      expect((await get('from=2026-01-01&to=2026-01-02&group=year')).status).toBe(400);
      expect((await get('from=2026-01-01&to=2026-01-02&extra=1')).status).toBe(400);
      expect((await get('from=2025-01-01&to=2026-01-02')).status).toBe(400); // over 366 days
      expect((await get('from=2025-01-01&to=2025-12-31')).status).toBe(200);
    });
  });

  describe('exporting', () => {
    const download = (section: string, branch: string) =>
      app.inject({
        method: 'GET',
        url: `/v1/reports/sales/export?section=${section}&from=${today()}&to=${today()}&branchId=${branch}`,
        headers: { authorization: `Bearer ${owner.token}`, 'x-business-id': businessA },
      });

    it('downloads a section as a spreadsheet-safe CSV with plain rand figures', async () => {
      const branch = await freshBranch();
      // Costs more than it sells for, so its profit is a real negative number.
      const loss = await sell(
        asOwner,
        branch,
        await makeVariant(branch, { name: '=HYPERLINK("http://evil")', costPriceCents: 9000 }),
        5,
      );
      expect(loss.status, loss.text).toBe(201);
      const res = await download('products', branch);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toContain("'=HYPERLINK"); // a name that starts with = is neutralised
      expect(res.body).toMatch(/,-232\.61\r\n/);
      const summary = await download('summary', branch);
      expect(summary.body).toContain('"Net sales (R, excl. VAT)",217.39');
      const denied = await asCashier(
        'GET',
        `/v1/reports/sales/export?section=summary&from=${today()}&to=${today()}`,
      );
      expect(denied.status).toBe(403);
      const bad = await asOwner(
        'GET',
        `/v1/reports/sales/export?section=nope&from=${today()}&to=${today()}`,
      );
      expect(bad.status).toBe(400);
    });
  });
});
