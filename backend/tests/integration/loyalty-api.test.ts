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

/** Phase 7b: loyalty points and rewards. */
describe('loyalty', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let owner: TestUser;
  let manager: TestUser;
  let cashier: TestUser;
  let rival: TestUser;
  let businessA: string;
  let businessB: string;
  let mainA: string;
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

  /** A phone number no other test uses. */
  const phone = () => `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

  async function makeVariant() {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: 5000,
      costPriceCents: 2000,
      trackStock: true,
    });
    expect(res.status, res.text).toBe(201);
    await asOwner('POST', '/v1/stock/adjustments', {
      branchId: mainA,
      variantId: res.json.variantId,
      quantity: 20,
      reason: 'stock_in',
    });
    return res.json.variantId as string;
  }

  const sell = (who: As, variantId: string, extra: Record<string, unknown> = {}) =>
    who('POST', '/v1/sales', {
      branchId: mainA,
      idempotencyKey: unique('key')
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .padEnd(10, '0'),
      items: [{ variantId, quantity: 2 }],
      payments: [{ method: 'cash', tenderedCents: 10000 }],
      ...extra,
    });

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
      createTestUser(local, 'ly-owner'),
      createTestUser(local, 'ly-manager'),
      createTestUser(local, 'ly-cashier'),
      createTestUser(local, 'ly-rival'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Loyalty Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Loyalty Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    mainA = (await asOwner('GET', '/v1/branches')).json[0].id;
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

  const setup = (enabled = true, pointsPerRand = 1) =>
    asOwner('PUT', '/v1/loyalty/settings', { enabled, pointsPerRand });
  const member = async (name = unique('Member')) => {
    const c = await asOwner('POST', '/v1/customers', { name, phone: phone() });
    const joined = await asCashier('POST', `/v1/customers/${c.json.id}/loyalty/enrol`, {
      consent: true,
    });
    expect(joined.status, joined.text).toBe(200);
    return c.json.id as string;
  };
  const pointsOf = async (id: string) =>
    (await asOwner('GET', `/v1/customers/${id}`)).json.loyaltyPoints as number;
  const ledgerTotal = async (id: string) => {
    const rows = await serviceClient(local)
      .from('loyalty_ledger')
      .select('points')
      .eq('customer_id', id);
    return (rows.data ?? []).reduce((sum: number, r: any) => sum + r.points, 0);
  };
  const reward = async (pointsCost = 50, discountCents = 1000, name = unique('Reward')) => {
    const res = await asOwner('POST', '/v1/loyalty/rewards', { name, pointsCost, discountCents });
    expect(res.status, res.text).toBe(201);
    return res.json as { id: string; name: string };
  };
  const adjust = (id: string, points: number, reason = 'Goodwill') =>
    asOwner('POST', `/v1/customers/${id}/loyalty/adjust`, { points, reason });

  describe('switching it on', () => {
    it('is off by default, and only managers can change the settings and rewards', async () => {
      const before = await asCashier('GET', '/v1/loyalty');
      expect(before.json).toMatchObject({ enabled: false, pointsPerRand: 1, rewards: [] });
      expect(
        (await asCashier('PUT', '/v1/loyalty/settings', { enabled: true, pointsPerRand: 1 }))
          .status,
      ).toBe(403);
      expect(
        (
          await asCashier('POST', '/v1/loyalty/rewards', {
            name: 'x',
            pointsCost: 1,
            discountCents: 1,
          })
        ).status,
      ).toBe(403);
      const on = await asManager('PUT', '/v1/loyalty/settings', {
        enabled: true,
        pointsPerRand: 2,
      });
      expect(on.status, on.text).toBe(200);
      expect(on.json).toMatchObject({ enabled: true, pointsPerRand: 2 });
      await setup(true, 1);
    });

    it('validates settings and rewards, and rejects unknown fields', async () => {
      expect(
        (await asOwner('PUT', '/v1/loyalty/settings', { enabled: true, pointsPerRand: 0 })).status,
      ).toBe(400);
      expect(
        (
          await asOwner('PUT', '/v1/loyalty/settings', {
            enabled: true,
            pointsPerRand: 1,
            points: 5,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await asOwner('POST', '/v1/loyalty/rewards', {
            name: 'Free',
            pointsCost: 0,
            discountCents: 100,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await asOwner('POST', '/v1/loyalty/rewards', {
            name: 'Free',
            pointsCost: 10,
            discountCents: 0,
          })
        ).status,
      ).toBe(400);
    });

    it('lists switched-off rewards for managers only, and keeps names unique', async () => {
      const r = await reward(80, 500, 'Dup Reward');
      const dup = await asOwner('POST', '/v1/loyalty/rewards', {
        name: 'dup reward',
        pointsCost: 5,
        discountCents: 5,
      });
      expect(dup.status).toBe(409);
      await asOwner('PATCH', `/v1/loyalty/rewards/${r.id}`, { isActive: false });
      const forManager = await asManager('GET', '/v1/loyalty');
      expect(forManager.json.rewards.map((x: any) => x.id)).toContain(r.id);
      const forCashier = await asCashier('GET', '/v1/loyalty');
      expect(forCashier.json.rewards.map((x: any) => x.id)).not.toContain(r.id);
    });

    it('keeps one business’s programme away from another', async () => {
      const theirs = await asRival('GET', '/v1/loyalty');
      expect(theirs.json.enabled).toBe(false);
      const r = await reward();
      expect(
        (await asRival('PATCH', `/v1/loyalty/rewards/${r.id}`, { isActive: false })).status,
      ).toBe(404);
    });
  });

  describe('joining', () => {
    it('needs loyalty switched on and a recorded consent, and a customer can join once', async () => {
      await setup(false);
      const c = await asOwner('POST', '/v1/customers', { name: unique('Joiner') });
      const off = await asCashier('POST', `/v1/customers/${c.json.id}/loyalty/enrol`, {
        consent: true,
      });
      expect(off.status).toBe(409);
      await setup(true);
      expect((await asCashier('POST', `/v1/customers/${c.json.id}/loyalty/enrol`, {})).status).toBe(
        400,
      );
      expect(
        (await asCashier('POST', `/v1/customers/${c.json.id}/loyalty/enrol`, { consent: false }))
          .status,
      ).toBe(400);
      const ok = await asCashier('POST', `/v1/customers/${c.json.id}/loyalty/enrol`, {
        consent: true,
      });
      expect(ok.status, ok.text).toBe(200);
      expect(ok.json).toMatchObject({ loyaltyEnrolled: true, loyaltyPoints: 0 });
      expect(
        (await asCashier('POST', `/v1/customers/${c.json.id}/loyalty/enrol`, { consent: true }))
          .status,
      ).toBe(409);
    });
  });

  describe('earning', () => {
    it('earns on what was paid, excluding VAT, rounded down, and only for members', async () => {
      await setup(true, 1);
      const v = await makeVariant(); // R50.00 including 15% VAT: R43.48 ex VAT
      const m = await member();
      const sale = await sell(asCashier, v, { customerId: m });
      expect(sale.status, sale.text).toBe(201);
      // 2 x R50.00 = R100.00 incl VAT = R86.96 ex VAT -> 86 points at 1 per R1.
      expect(sale.json.loyalty).toMatchObject({ earned: 86, redeemed: 0, balance: 86 });
      expect(await pointsOf(m)).toBe(86);

      const plain = await asOwner('POST', '/v1/customers', { name: unique('Plain') });
      const none = await sell(asOwner, v, { customerId: plain.json.id });
      expect(none.json.loyalty ?? null).toBeNull();
      expect(await pointsOf(plain.json.id)).toBe(0);
    });

    it('uses the business’s earning rate, and earns nothing while switched off', async () => {
      const v = await makeVariant();
      const m = await member();
      await setup(true, 3);
      const triple = await sell(asOwner, v, { customerId: m });
      expect(triple.json.loyalty.earned).toBe(260); // floor(8696 * 3 / 100)
      await setup(false);
      const off = await sell(asOwner, v, { customerId: m });
      expect(off.json.loyalty ?? null).toBeNull();
      expect(await pointsOf(m)).toBe(260);
      await setup(true, 1);
    });

    it('earns on the amount after a discount', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const sale = await sell(asOwner, v, {
        customerId: m,
        discount: { type: 'amount', value: 2000, reason: 'Loyal' },
      });
      expect(sale.status, sale.text).toBe(201);
      // R100.00 - R20.00 = R80.00 incl VAT = R69.57 ex VAT -> 69 points.
      expect(sale.json.loyalty.earned).toBe(69);
    });

    it('records the sale’s points on its detail and keeps the ledger in step with the balance', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const sale = await sell(asCashier, v, { customerId: m });
      const detail = await asCashier('GET', `/v1/sales/${sale.json.saleId}`);
      expect(detail.json.loyalty).toMatchObject({ earned: 86, redeemed: 0, balance: 86 });
      expect(detail.json.customer).toMatchObject({ id: m });
      expect(await ledgerTotal(m)).toBe(await pointsOf(m));
    });

    it('does not earn twice when a sale is replayed', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const key = unique('replay')
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .padEnd(10, '0');
      const a = await sell(asOwner, v, { idempotencyKey: key, customerId: m });
      const b = await sell(asOwner, v, { idempotencyKey: key, customerId: m });
      expect(b.status).toBe(200);
      expect(a.json.loyalty.earned).toBe(86);
      expect(await pointsOf(m)).toBe(86);
    });
  });

  describe('redeeming a reward', () => {
    it('takes the reward off the whole sale, spends the points, and lets a cashier do it', async () => {
      await setup(true, 1);
      const r = await reward(50, 1000);
      const v = await makeVariant();
      const m = await member();
      expect((await adjust(m, 100)).status).toBe(200);
      const sale = await sell(asCashier, v, { customerId: m, rewardId: r.id });
      expect(sale.status, sale.text).toBe(201);
      const detail = await asOwner('GET', `/v1/sales/${sale.json.saleId}`);
      // R100.00 - R10.00 reward = R90.00 incl VAT.
      expect(detail.json.totalCents).toBe(9000);
      expect(detail.json.discountCents).toBe(1000);
      expect(detail.json.discountReason).toContain('Loyalty reward');
      expect(detail.json.loyalty).toMatchObject({ redeemed: 50, rewardName: r.name });
      // R90.00 incl VAT = R78.26 ex VAT -> 78 earned; 100 - 50 + 78 = 128.
      expect(sale.json.loyalty).toMatchObject({ earned: 78, redeemed: 50, balance: 128 });
      expect(await pointsOf(m)).toBe(128);
      expect(await ledgerTotal(m)).toBe(128);
    });

    it('refuses a reward the customer cannot afford, and one that is switched off', async () => {
      await setup(true, 1);
      const r = await reward(500, 5000);
      const v = await makeVariant();
      const m = await member();
      const poor = await sell(asOwner, v, { customerId: m, rewardId: r.id });
      expect(poor.status).toBe(409);
      expect(poor.json.error.message).toMatch(/Not enough points/);
      await adjust(m, 600);
      await asOwner('PATCH', `/v1/loyalty/rewards/${r.id}`, { isActive: false });
      expect((await sell(asOwner, v, { customerId: m, rewardId: r.id })).status).toBe(404);
      expect(await pointsOf(m)).toBe(600);
    });

    it('needs a member of an enabled programme, and a customer', async () => {
      await setup(true, 1);
      const r = await reward(10, 100);
      const v = await makeVariant();
      const nonMember = await asOwner('POST', '/v1/customers', { name: unique('NonMember') });
      expect(
        (await sell(asOwner, v, { customerId: nonMember.json.id, rewardId: r.id })).status,
      ).toBe(409);
      expect((await sell(asOwner, v, { rewardId: r.id })).status).toBe(400);
      const m = await member();
      await adjust(m, 20);
      await setup(false);
      expect((await sell(asOwner, v, { customerId: m, rewardId: r.id })).status).toBe(409);
      await setup(true, 1);
    });

    it('cannot be combined with any other discount, and a cashier still cannot discount by hand', async () => {
      await setup(true, 1);
      const r = await reward(10, 100);
      const v = await makeVariant();
      const m = await member();
      await adjust(m, 50);
      const both = await sell(asOwner, v, {
        customerId: m,
        rewardId: r.id,
        discount: { type: 'amount', value: 100 },
      });
      expect(both.status).toBe(400);
      const line = await sell(asOwner, v, {
        customerId: m,
        rewardId: r.id,
        items: [{ variantId: v, quantity: 2, discount: { type: 'percent', value: 5 } }],
      });
      expect(line.status).toBe(400);
      const manual = await sell(asCashier, v, {
        customerId: m,
        discount: { type: 'amount', value: 100 },
      });
      expect(manual.status).toBe(403);
      // After the cashier redeemed a reward, a manual discount by the same cashier still fails.
      expect((await sell(asCashier, v, { customerId: m, rewardId: r.id })).status).toBe(201);
      expect(
        (await sell(asCashier, v, { customerId: m, discount: { type: 'amount', value: 100 } }))
          .status,
      ).toBe(403);
    });

    it('refuses a reward worth more than the sale, spending nothing', async () => {
      await setup(true, 1);
      const r = await reward(10, 99_999);
      const v = await makeVariant();
      const m = await member();
      await adjust(m, 50);
      const res = await sell(asOwner, v, { customerId: m, rewardId: r.id });
      expect(res.status).toBe(400);
      expect(await pointsOf(m)).toBe(50);
    });

    it('cannot be spent twice at the same moment', async () => {
      await setup(true, 1);
      const r = await reward(100, 500);
      const v = await makeVariant();
      const m = await member();
      await adjust(m, 100);
      const results = await Promise.all([
        sell(asOwner, v, { customerId: m, rewardId: r.id }),
        sell(asOwner, v, { customerId: m, rewardId: r.id }),
        sell(asOwner, v, { customerId: m, rewardId: r.id }),
      ]);
      expect(results.filter((x) => x.status === 201)).toHaveLength(1);
      expect(results.filter((x) => x.status === 409)).toHaveLength(2);
      expect(await ledgerTotal(m)).toBe(await pointsOf(m));
    });
  });

  describe('refunds', () => {
    const refundBody = (saleDetail: any, quantity: number) => ({
      branchId: mainA,
      idempotencyKey: unique('rf')
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .padEnd(10, '0'),
      reason: 'Faulty',
      items: [{ lineNo: saleDetail.items[0].lineNo, quantity }],
      payments: [{ method: 'cash' }],
    });

    it('takes back a proportional share of the points, adding up across refunds', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const sale = await sell(asOwner, v, { customerId: m }); // 86 points, 2 units
      const detail = (await asOwner('GET', `/v1/sales/${sale.json.saleId}`)).json;
      expect(
        (await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, refundBody(detail, 1)))
          .status,
      ).toBe(201);
      expect(await pointsOf(m)).toBe(43); // half back
      expect(
        (await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, refundBody(detail, 1)))
          .status,
      ).toBe(201);
      expect(await pointsOf(m)).toBe(0);
      expect(await ledgerTotal(m)).toBe(0);
    });

    it('lets the balance go negative rather than blocking the refund', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const sale = await sell(asOwner, v, { customerId: m });
      await adjust(m, -80);
      expect(await pointsOf(m)).toBe(6);
      const detail = (await asOwner('GET', `/v1/sales/${sale.json.saleId}`)).json;
      const res = await asOwner(
        'POST',
        `/v1/sales/${sale.json.saleId}/refunds`,
        refundBody(detail, 2),
      );
      expect(res.status, res.text).toBe(201);
      expect(await pointsOf(m)).toBe(-80);
      expect(await ledgerTotal(m)).toBe(-80);
    });

    it('still refunds a customer who has since left the programme', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const sale = await sell(asOwner, v, { customerId: m });
      expect((await asOwner('POST', `/v1/customers/${m}/loyalty/leave`)).status).toBe(200);
      const detail = (await asOwner('GET', `/v1/sales/${sale.json.saleId}`)).json;
      expect(
        (await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, refundBody(detail, 1)))
          .status,
      ).toBe(201);
      expect(await pointsOf(m)).toBe(0);
    });
  });

  describe('adjusting, leaving and anonymising', () => {
    it('needs a reason, cannot go below zero, and is for managers only', async () => {
      await setup(true, 1);
      const m = await member();
      expect(
        (await asCashier('POST', `/v1/customers/${m}/loyalty/adjust`, { points: 5, reason: 'x' }))
          .status,
      ).toBe(403);
      expect(
        (await asOwner('POST', `/v1/customers/${m}/loyalty/adjust`, { points: 5 })).status,
      ).toBe(400);
      expect((await adjust(m, 0)).status).toBe(400);
      expect((await adjust(m, 5, '   ')).status).toBe(400);
      expect((await adjust(m, -5)).status).toBe(409);
      const ok = await asManager('POST', `/v1/customers/${m}/loyalty/adjust`, {
        points: 40,
        reason: 'Birthday',
      });
      expect(ok.json.loyaltyPoints).toBe(40);
      const ledger = await asManager('GET', `/v1/customers/${m}/loyalty`);
      expect(ledger.json.items[0]).toMatchObject({
        points: 40,
        reason: 'adjustment',
        note: 'Birthday',
      });
      expect((await asCashier('GET', `/v1/customers/${m}/loyalty`)).status).toBe(403);
    });

    it('forfeits points on leaving, with the ledger showing it', async () => {
      await setup(true, 1);
      const m = await member();
      await adjust(m, 70);
      const res = await asOwner('POST', `/v1/customers/${m}/loyalty/leave`);
      expect(res.json).toMatchObject({ loyaltyEnrolled: false, loyaltyPoints: 0 });
      expect(await ledgerTotal(m)).toBe(0);
      const v = await makeVariant();
      const sale = await sell(asOwner, v, { customerId: m });
      expect(sale.json.loyalty ?? null).toBeNull();
      expect((await asCashier('POST', `/v1/customers/${m}/loyalty/leave`)).status).toBe(403);
    });

    it('zeroes the balance when a customer is anonymised, and still refunds their sales', async () => {
      await setup(true, 1);
      const v = await makeVariant();
      const m = await member();
      const sale = await sell(asOwner, v, { customerId: m });
      const res = await asOwner('POST', `/v1/customers/${m}/anonymise`);
      expect(res.status, res.text).toBe(200);
      expect(res.json).toMatchObject({
        loyaltyEnrolled: false,
        loyaltyPoints: 0,
        anonymised: true,
      });
      const detail = (await asOwner('GET', `/v1/sales/${sale.json.saleId}`)).json;
      const refund = await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, {
        branchId: mainA,
        idempotencyKey: unique('rf')
          .replace(/[^A-Za-z0-9_-]/g, '_')
          .padEnd(10, '0'),
        reason: 'Faulty',
        items: [{ lineNo: detail.items[0].lineNo, quantity: 1 }],
        payments: [{ method: 'cash' }],
      });
      expect(refund.status, refund.text).toBe(201);
      expect(await ledgerTotal(m)).toBe(0);
    });
  });

  describe('integrity and privacy', () => {
    it('cannot be changed once written, even by the backend’s own role, and browsers cannot write', async () => {
      await setup(true, 1);
      const m = await member();
      await adjust(m, 10);
      const service = serviceClient(local);
      const rows = await service.from('loyalty_ledger').select('id').eq('customer_id', m);
      const id = rows.data?.[0]?.id;
      expect(
        (await service.from('loyalty_ledger').update({ points: 999 }).eq('id', id)).error,
      ).not.toBeNull();
      expect((await service.from('loyalty_ledger').delete().eq('id', id)).error).not.toBeNull();
      expect(
        (
          await clientFor(local, owner.token)
            .from('loyalty_rewards')
            .insert({ business_id: businessA, name: 'Hack', points_cost: 1, discount_cents: 1 })
        ).error,
      ).not.toBeNull();
    });

    it('hides the ledger from cashiers in the database itself', async () => {
      await setup(true, 1);
      const m = await member();
      await adjust(m, 10);
      const asCash = await clientFor(local, cashier.token)
        .from('loyalty_ledger')
        .select('*')
        .eq('customer_id', m);
      expect(asCash.data ?? []).toHaveLength(0);
      const asMgr = await clientFor(local, manager.token)
        .from('loyalty_ledger')
        .select('*')
        .eq('customer_id', m);
      expect((asMgr.data ?? []).length).toBeGreaterThan(0);
    });

    it('audits changes without personal data', async () => {
      await setup(true, 4);
      const m = await member();
      await adjust(m, 25, 'secret reason text');
      const rows = await serviceClient(local)
        .from('audit_log')
        .select('action, metadata')
        .eq('business_id', businessA)
        .like('action', 'loyalty.%');
      const actions = (rows.data ?? []).map((r: any) => r.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'loyalty.settings_changed',
          'loyalty.enrolled',
          'loyalty.adjusted',
        ]),
      );
      expect(JSON.stringify(rows.data)).not.toContain('secret reason');
      await setup(true, 1);
    });
  });
});
