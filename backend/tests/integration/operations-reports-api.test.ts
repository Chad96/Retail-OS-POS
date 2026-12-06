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

/** Phase 8b: stock valuation, VAT report and register reconciliation. */
describe('stock, VAT and register reports', () => {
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
      createTestUser(local, 'ob-owner'),
      createTestUser(local, 'ob-manager'),
      createTestUser(local, 'ob-cashier'),
      createTestUser(local, 'ob-rival'),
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

  const range = () => `from=${today()}&to=${today()}`;
  const vat = (who: As, branchId: string) =>
    who('GET', `/v1/reports/vat?${range()}&branchId=${branchId}`);
  const registers = (who: As, branchId: string) =>
    who('GET', `/v1/reports/registers?${range()}&branchId=${branchId}`);
  const stock = (who: As, branchId: string) => who('GET', `/v1/reports/stock?branchId=${branchId}`);

  describe('stock valuation', () => {
    it('values stock on hand at cost and at the selling price', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch); // 50 units, R20 cost, R50 price
      expect((await sell(asOwner, branch, v, 2)).status).toBe(201); // 48 left
      const res = await stock(asOwner, branch);
      expect(res.status, res.text).toBe(200);
      expect(res.json.canSeeCosts).toBe(true);
      expect(res.json.totals).toMatchObject({
        units: 48,
        linesInStock: 1,
        costValueCents: 96000,
        retailValueCents: 240000,
        negativeLines: 0,
        noCostLines: 0,
      });
      expect(res.json.byBranch).toHaveLength(1);
      expect(res.json.topLines[0]).toMatchObject({
        variantId: v,
        units: 48,
        costValueCents: 96000,
      });
    });

    it('counts oversold stock separately and never values it', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      expect((await sell(asOwner, branch, v, 51)).status).toBe(201); // -1
      const res = await stock(asOwner, branch);
      expect(res.json.totals).toMatchObject({
        units: 0,
        linesInStock: 0,
        costValueCents: 0,
        negativeLines: 1,
        negativeUnits: 1,
      });
    });

    it('flags in-stock products that have no cost price', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch, { costPriceCents: 0 });
      const res = await stock(asOwner, branch);
      expect(res.json.totals).toMatchObject({ noCostLines: 1, costValueCents: 0 });
      expect(res.json.topLines.find((l: any) => l.variantId === v).noCost).toBe(true);
    });

    it('hides cost from people without the cost permission, in the API and the CSV', async () => {
      const branch = await freshBranch();
      await makeVariant(branch);
      limited = await createTestUser(local, 'ob-limited');
      await invite(limited, await noCostRole(), null);
      const asLimited = as(
        () => limited,
        () => businessA,
      );
      const res = await stock(asLimited, branch);
      expect(res.status, res.text).toBe(200);
      expect(res.json.canSeeCosts).toBe(false);
      expect(res.json.totals.costValueCents).toBeNull();
      expect(res.json.totals.retailValueCents).toBe(250000);
      expect(res.json.topLines[0].costValueCents).toBeNull();
      const csv = await asLimited(
        'GET',
        `/v1/reports/stock/export?section=products&branchId=${branch}`,
      );
      expect(csv.status).toBe(200);
      expect(csv.text).not.toContain('cost');
      const owned = await asOwner(
        'GET',
        `/v1/reports/stock/export?section=products&branchId=${branch}`,
      );
      expect(owned.text).toContain('Value at cost');
    });

    it('exports every section as CSV', async () => {
      const branch = await freshBranch();
      await makeVariant(branch);
      for (const section of ['summary', 'branches', 'categories', 'products']) {
        const res = await asOwner(
          'GET',
          `/v1/reports/stock/export?section=${section}&branchId=${branch}`,
        );
        expect(res.status, `${section}: ${res.text}`).toBe(200);
        expect(res.text.length).toBeGreaterThan(20);
      }
      expect((await asOwner('GET', '/v1/reports/stock/export?section=nope')).status).toBe(400);
    });
  });

  describe('VAT report', () => {
    it('shows output VAT by rate, less VAT on refunds', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      const sale = await sell(asOwner, branch, v, 2);
      expect((await refund(branch, sale.json.saleId, 1)).status).toBe(201);
      const res = await vat(asOwner, branch);
      expect(res.status, res.text).toBe(200);
      expect(res.json.byRate).toHaveLength(1);
      expect(res.json.byRate[0]).toMatchObject({
        treatment: 'standard',
        rateBps: 1500,
        salesInclCents: 10000,
        salesVatCents: 1304,
        refundsInclCents: 5000,
        refundsVatCents: 652,
        netInclCents: 5000,
        netVatCents: 652,
        netExclCents: 4348,
      });
      expect(res.json.totals).toMatchObject({ netVatCents: 652, netExclCents: 4348 });
    });

    it('agrees with the sales report for the same period', async () => {
      const branch = await freshBranch();
      const v = await makeVariant(branch);
      await sell(asOwner, branch, v, 3);
      const sales = (await report(asOwner, branch)).json.totals;
      const taxes = (await vat(asOwner, branch)).json.totals;
      expect(taxes.netVatCents).toBe(sales.vatCents);
      expect(taxes.netInclCents).toBe(sales.netSalesCents);
    });

    it('exports CSV and rejects a bad range', async () => {
      const branch = await freshBranch();
      const csv = await asOwner('GET', `/v1/reports/vat/export?${range()}&branchId=${branch}`);
      expect(csv.status).toBe(200);
      expect(csv.text).toContain('Net VAT (R)');
      const bad = await asOwner('GET', `/v1/reports/vat?from=2026-02-02&to=2026-02-01`);
      expect(bad.status).toBe(400);
    });
  });

  describe('register reconciliation', () => {
    async function closedShift(branch: string, who: As, counted: number, reason?: string) {
      const reg = await asOwner('POST', '/v1/registers', {
        branchId: branch,
        name: unique('Till'),
      });
      expect(reg.status, reg.text).toBe(201);
      const open = await who('POST', '/v1/shifts', {
        registerId: reg.json.id,
        openingFloatCents: 10000,
      });
      expect(open.status, open.text).toBe(201);
      const v = await makeVariant(branch);
      expect((await sell(who, branch, v, 2)).status).toBe(201); // R100 cash
      const closed = await who('POST', `/v1/shifts/${open.json.id}/close`, {
        countedCents: counted,
        ...(reason ? { reason } : {}),
      });
      expect(closed.status, closed.text).toBe(200);
      return open.json.id as string;
    }

    it('lists a shift with expected, counted and the difference', async () => {
      const branch = await freshBranch();
      const shift = await closedShift(branch, asOwner, 19500, 'Gave wrong change');
      const res = await registers(asOwner, branch);
      expect(res.status, res.text).toBe(200);
      expect(res.json.totals).toMatchObject({
        shifts: 1,
        closedShifts: 1,
        balancedShifts: 0,
        shortCents: 500,
        overCents: 0,
        netVarianceCents: -500,
      });
      expect(res.json.shifts[0]).toMatchObject({
        shiftId: shift,
        status: 'closed',
        openingFloatCents: 10000,
        cashSalesCents: 10000,
        expectedCents: 20000,
        countedCents: 19500,
        varianceCents: -500,
        varianceReason: 'Gave wrong change',
      });
    });

    it('counts balanced and open shifts', async () => {
      const branch = await freshBranch();
      await closedShift(branch, asOwner, 20000);
      const reg = await asOwner('POST', '/v1/registers', {
        branchId: branch,
        name: unique('Till'),
      });
      const open = await asManager('POST', '/v1/shifts', {
        registerId: reg.json.id,
        openingFloatCents: 5000,
      });
      expect(open.status, open.text).toBe(201);
      const res = await registers(asOwner, branch);
      expect(res.json.totals).toMatchObject({ shifts: 2, openShifts: 1, balancedShifts: 1 });
      expect(
        (await asManager('POST', `/v1/shifts/${open.json.id}/close`, { countedCents: 5000 }))
          .status,
      ).toBe(200);
    });

    it('shows a flagged close until a manager reviews it', async () => {
      const branch = await freshBranch();
      const shift = await closedShift(branch, asManager, 5000, 'Big gap'); // R150 short
      const before = await registers(asOwner, branch);
      expect(before.json.totals).toMatchObject({ flaggedShifts: 1, awaitingReview: 1 });
      expect(
        (await asOwner('POST', `/v1/shifts/${shift}/review`, { note: 'Checked' })).status,
      ).toBe(200);
      const after = await registers(asOwner, branch);
      expect(after.json.totals).toMatchObject({ flaggedShifts: 1, awaitingReview: 0 });
      expect(after.json.shifts[0].reviewed).toBe(true);
    });

    it('exports CSV', async () => {
      const branch = await freshBranch();
      await closedShift(branch, asOwner, 20000);
      const csv = await asOwner(
        'GET',
        `/v1/reports/registers/export?${range()}&branchId=${branch}`,
      );
      expect(csv.status, csv.text).toBe(200);
      expect(csv.text).toContain('Expected cash (R)');
      expect(csv.text).toContain('200');
    });
  });

  describe('who can see them', () => {
    it('refuses a cashier on all three reports', async () => {
      const branch = await freshBranch();
      expect((await stock(asCashier, branch)).status).toBe(403);
      expect((await vat(asCashier, branch)).status).toBe(403);
      expect((await registers(asCashier, branch)).status).toBe(403);
    });

    it('keeps another business out, and refuses a branch that is not yours', async () => {
      const branch = await freshBranch();
      await makeVariant(branch);
      expect((await stock(asRival, branch)).status).toBe(404);
      expect((await vat(asRival, branch)).status).toBe(404);
      expect((await registers(asRival, branch)).status).toBe(404);
      const rivalAll = await asRival('GET', '/v1/reports/stock');
      expect(rivalAll.json.totals.units).toBe(0);
    });

    it('limits a branch-restricted person to their own branches', async () => {
      const mine = await freshBranch();
      const other = await freshBranch();
      await makeVariant(mine);
      await makeVariant(other);
      const restricted = await createTestUser(local, 'ob-restricted');
      await invite(restricted, await noCostRole(), [mine]);
      const asRestricted = as(
        () => restricted,
        () => businessA,
      );
      expect((await stock(asRestricted, other)).status).toBe(403);
      expect((await vat(asRestricted, other)).status).toBe(403);
      expect((await registers(asRestricted, other)).status).toBe(403);
      const all = await asRestricted('GET', '/v1/reports/stock');
      expect(all.json.byBranch.map((b: any) => b.branchId)).toEqual([mine]);
    });
  });
});
