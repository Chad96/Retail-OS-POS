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

/** Phase 5a: registers and shifts. */
describe('registers and shifts', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;

  let owner: TestUser;
  let cashier: TestUser;
  let cashier2: TestUser;
  let rival: TestUser; // owner of another business
  let limited: TestUser; // manager who can only use the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string;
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
  const asOwner: As = (method, url, body) =>
    call(method, url, { token: owner.token, business: businessA, body });
  const asCashier: As = (method, url, body) =>
    call(method, url, { token: cashier.token, business: businessA, body });
  const asCashier2: As = (method, url, body) =>
    call(method, url, { token: cashier2.token, business: businessA, body });
  const asRival: As = (method, url, body) =>
    call(method, url, { token: rival.token, business: businessB, body });
  const asLimited: As = (method, url, body) =>
    call(method, url, { token: limited.token, business: businessA, body });

  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  const key = () => `k_${seq++}_${Math.random().toString(36).slice(2)}_${Date.now()}`;

  async function makeVariant(price = 1000, stock = 50) {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: price,
      costPriceCents: 400,
      trackStock: true,
    });
    expect(res.status, res.text).toBe(201);
    const variantId = res.json.variantId as string;
    const add = await asOwner('POST', '/v1/stock/adjustments', {
      branchId: mainA,
      variantId,
      quantity: stock,
      reason: 'stock_in',
    });
    expect(add.status, add.text).toBe(201);
    return variantId;
  }

  const card = (cents: number, reference = 'AUTH-1') => ({
    method: 'card',
    amountCents: cents,
    reference,
  });
  const cash = (cents: number) => ({ method: 'cash', tenderedCents: cents });

  const sellAs = (
    as: As,
    variantId: string,
    quantity: number,
    payments: unknown[],
    branchId = mainA,
  ) =>
    as('POST', '/v1/sales', {
      branchId,
      idempotencyKey: key(),
      items: [{ variantId, quantity }],
      payments,
    });

  const createRegister = (
    as: As,
    name: string,
    extra: Record<string, unknown> = {},
    branchId = mainA,
  ) => as('POST', '/v1/registers', { branchId, name, ...extra });

  const open = (as: As, registerId: string, floatCents: number) =>
    as('POST', '/v1/shifts', { registerId, openingFloatCents: floatCents });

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

  let till1: string;
  let till2: string;
  let till3: string;

  beforeAll(async () => {
    local = getLocalSupabase();
    app = await buildTestApp(local);
    [owner, cashier, cashier2, rival, limited] = await Promise.all([
      createTestUser(local, 'rg-owner'),
      createTestUser(local, 'rg-cashier'),
      createTestUser(local, 'rg-cashier2'),
      createTestUser(local, 'rg-rival'),
      createTestUser(local, 'rg-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Register Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Register Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    shopA = (await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' })).json.id;
    mainA = (await asOwner('GET', '/v1/branches')).json.find((x: any) => x.code === 'MAIN').id;
    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(cashier, 'cashier', true);
    await join(cashier2, 'cashier', true);
    await join(limited, 'manager', false, [shopA]);
    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('before any register exists', () => {
    it('lets a branch sell exactly as it always did', async () => {
      const v = await makeVariant(2000);
      const sale = await sellAs(asCashier, v, 1, [card(2000)]);
      expect(sale.status, sale.text).toBe(201);
      const current = await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`);
      expect(current.json).toEqual({ required: false, shift: null });
      // Not tied to any shift.
      const { data } = await serviceClient(local)
        .from('sales')
        .select('shift_id')
        .eq('id', sale.json.saleId);
      expect(data?.[0]?.shift_id).toBeNull();
    });
  });

  describe('creating registers', () => {
    it('is for owners and managers, with a unique name per branch', async () => {
      expect((await createRegister(asCashier, 'Sneaky till')).status).toBe(403);
      const made = await createRegister(asOwner, 'Till 1');
      expect(made.status, made.text).toBe(201);
      till1 = made.json.id;
      expect(made.json).toMatchObject({
        branchId: mainA,
        name: 'Till 1',
        isActive: true,
        varianceLimitCents: 10000,
        openShift: null,
      });
      const clash = await createRegister(asOwner, 'till 1');
      expect(clash.status).toBe(409);
      till2 = (await createRegister(asOwner, 'Till 2')).json.id;
      till3 = (await createRegister(asOwner, 'Till 3')).json.id;
    });

    it('validates the name and the limit, and accepts no unknown fields', async () => {
      expect((await createRegister(asOwner, 'x')).status).toBe(400);
      expect((await createRegister(asOwner, 'Okay name', { varianceLimitCents: -1 })).status).toBe(
        400,
      );
      expect((await createRegister(asOwner, 'Okay name', { isActive: false })).status).toBe(400);
    });

    it('keeps another branch and another business out of reach', async () => {
      expect((await createRegister(asLimited, 'Not here', {}, mainA)).status).toBe(404);
      const theirBranch = (await asRival('GET', '/v1/branches')).json[0].id;
      expect((await createRegister(asOwner, 'Cross', {}, theirBranch)).status).toBe(404);
      expect((await asRival('GET', `/v1/registers?branchId=${mainA}`)).status).toBe(404);
    });

    it('lists registers for anyone who may view them', async () => {
      const list = await asCashier('GET', `/v1/registers?branchId=${mainA}`);
      expect(list.status).toBe(200);
      expect(list.json.map((r: any) => r.name)).toEqual(['Till 1', 'Till 2', 'Till 3']);
    });
  });

  describe('selling needs an open shift once a branch has a register', () => {
    it('refuses a sale, burns no invoice number and moves no stock', async () => {
      const v = await makeVariant(2000);
      const before = await asOwner('GET', `/v1/sales?branchId=${mainA}`);
      const refused = await sellAs(asCashier, v, 1, [card(2000)]);
      expect(refused.status).toBe(409);
      expect(refused.json.error.message).toMatch(/Open your register before selling/);
      const stock = await asOwner('GET', `/v1/stock?branchId=${mainA}&pageSize=100`);
      expect(stock.json.items.find((i: any) => i.variantId === v).quantity).toBe(50);
      const after = await asOwner('GET', `/v1/sales?branchId=${mainA}`);
      expect(after.json.total).toBe(before.json.total);
    });

    it('still lets a branch without registers sell', async () => {
      const v = await makeVariant(1000);
      await asOwner('POST', '/v1/stock/adjustments', {
        branchId: shopA,
        variantId: v,
        quantity: 5,
        reason: 'stock_in',
      });
      const sale = await sellAs(asOwner, v, 1, [card(1000)], shopA);
      expect(sale.status, sale.text).toBe(201);
    });

    it('refuses a refund too, until the person has a shift', async () => {
      const v = await makeVariant(2000);
      // Sell while no register is open for the owner? The owner has no shift, so sell as a cashier.
      const opened = await open(asCashier, till3, 0);
      expect(opened.status, opened.text).toBe(201);
      const sale = await sellAs(asCashier, v, 1, [card(2000)]);
      expect(sale.status, sale.text).toBe(201);
      const denied = await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, {
        branchId: mainA,
        idempotencyKey: key(),
        reason: 'Changed their mind',
        items: [{ lineNo: 1, quantity: 1 }],
        payments: [card(2000, 'RF-1')],
      });
      expect(denied.status).toBe(409);
      expect(denied.json.error.message).toMatch(/Open your register before refunding/);
      // Leave the cashier's till 3 shift closed for later tests.
      const current = await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`);
      // A card sale puts no cash in the drawer, so the drawer should hold just the (empty) float.
      const closed = await asCashier('POST', `/v1/shifts/${current.json.shift.id}/close`, {
        countedCents: 0,
      });
      expect(closed.status, closed.text).toBe(200);
    });
  });

  describe('opening a shift', () => {
    it('records the float and shows as the current shift', async () => {
      const opened = await open(asCashier, till1, 10000);
      expect(opened.status, opened.text).toBe(201);
      expect(opened.json).toMatchObject({
        status: 'open',
        openingFloatCents: 10000,
        register: { id: till1, name: 'Till 1' },
        branch: { id: mainA, name: 'Main' },
      });
      expect(opened.json.openedByName).toBeTruthy();
      expect(opened.json.expectedCents).toBeNull();

      const current = await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`);
      expect(current.json.required).toBe(true);
      expect(current.json.shift.id).toBe(opened.json.id);

      // Others see that it is taken, and by whom.
      const list = await asCashier2('GET', `/v1/registers?branchId=${mainA}`);
      const taken = list.json.find((r: any) => r.id === till1);
      expect(taken.openShift).toMatchObject({ id: opened.json.id });
      expect(taken.openShift.openedByName).toBeTruthy();
      // The other person has no shift of their own.
      expect(
        (await asCashier2('GET', `/v1/shifts/current?branchId=${mainA}`)).json.shift,
      ).toBeNull();
    });

    it('allows one open shift per register and one per person', async () => {
      const sameRegister = await open(asCashier2, till1, 5000);
      expect(sameRegister.status).toBe(409);
      expect(sameRegister.json.error.message).toMatch(/already open/);
      const second = await open(asCashier, till2, 5000);
      expect(second.status).toBe(409);
      expect(second.json.error.message).toMatch(/already have Till 1 open/);
    });

    it('serialises people racing for the same register, and one person racing for two', async () => {
      const race = await Promise.all([open(asCashier2, till2, 100), open(asOwner, till2, 100)]);
      expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
      const winner = race.find((r) => r.status === 201)!;
      // Put it back.
      const who = winner === race[0] ? asCashier2 : asOwner;
      expect(
        (await who('POST', `/v1/shifts/${winner.json.id}/close`, { countedCents: 100 })).status,
      ).toBe(200);

      const twice = await Promise.all([open(asCashier2, till2, 0), open(asCashier2, till3, 0)]);
      expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);
      const kept = twice.find((r) => r.status === 201)!;
      expect(
        (await asCashier2('POST', `/v1/shifts/${kept.json.id}/close`, { countedCents: 0 })).status,
      ).toBe(200);
    });

    it('validates the float and refuses a register that is switched off or not found', async () => {
      expect((await open(asCashier2, till2, -5)).status).toBe(400);
      expect((await asCashier2('POST', '/v1/shifts', { registerId: till2 })).status).toBe(400);
      expect(
        (
          await asCashier2('POST', '/v1/shifts', {
            registerId: till2,
            openingFloatCents: 0,
            openedBy: owner.id,
          })
        ).status,
      ).toBe(400);
      expect((await open(asCashier2, '00000000-0000-0000-0000-000000000000', 0)).status).toBe(404);
      await asOwner('PATCH', `/v1/registers/${till2}`, { isActive: false });
      expect((await open(asCashier2, till2, 0)).status).toBe(409);
      await asOwner('PATCH', `/v1/registers/${till2}`, { isActive: true });
    });
  });

  describe('what should be in the drawer', () => {
    it('is the float plus cash taken, less cash paid back, and is hidden until the cashier counts', async () => {
      // The cashier already has Till 1 open with R100.00 float.
      const current = await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`);
      const shiftId = current.json.shift.id as string;

      const a = await makeVariant(4999);
      const b = await makeVariant(3000);
      const c = await makeVariant(5000);

      // R49.99 paid in cash: rounded to R50.00, so R50.00 goes in the drawer.
      const cashSale = await sellAs(asCashier, a, 1, [cash(5000)]);
      expect(cashSale.status, cashSale.text).toBe(201);
      // R30.00 on a card: nothing goes in the drawer.
      expect((await sellAs(asCashier, b, 1, [card(3000)])).status).toBe(201);
      // R50.00 split: R20.00 on a card, R30.00 cash handed over as R50.00 (R20.00 change back).
      expect((await sellAs(asCashier, c, 1, [card(2000), cash(5000)])).status).toBe(201);

      // The drawer should hold: 10000 float + 5000 + 3000 = 18000. A cashier is not told yet.
      const blind = await asCashier('GET', `/v1/shifts/${shiftId}`);
      expect(blind.status).toBe(200);
      expect(blind.json.expectedCents).toBeNull();
      expect(blind.json.totals).toMatchObject({
        saleCount: 3,
        salesTotalCents: 4999 + 3000 + 5000,
        refundCount: 0,
        cashSalesCents: null,
        cardSalesCents: null,
        cashRefundsCents: null,
        expectedCashCents: null,
      });

      // A manager sees it all, while it is still open.
      const managed = await asOwner('GET', `/v1/shifts/${shiftId}`);
      expect(managed.json.totals).toMatchObject({
        saleCount: 3,
        cashSalesCents: 8000,
        cardSalesCents: 5000,
        cashRefundsCents: 0,
        expectedCashCents: 18000,
      });

      // The sales are tied to this shift by the database.
      const { data } = await serviceClient(local)
        .from('sales')
        .select('shift_id')
        .eq('id', cashSale.json.saleId);
      expect(data?.[0]?.shift_id).toBe(shiftId);
    });

    it('takes cash refunds out of the drawer of whoever paid them, and ignores card refunds', async () => {
      const v = await makeVariant(6000);
      // The owner opens Till 2 and sells; the cashier's Till 1 stays open throughout.
      const ownerShift = await open(asOwner, till2, 2000);
      expect(ownerShift.status, ownerShift.text).toBe(201);
      const sale = await sellAs(asOwner, v, 2, [cash(12000)]);
      expect(sale.status, sale.text).toBe(201);
      // Refund one in cash (R60.00 goes back) and, on a card sale, one by card.
      const cashRefund = await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, {
        branchId: mainA,
        idempotencyKey: key(),
        reason: 'Changed their mind',
        items: [{ lineNo: 1, quantity: 1 }],
        payments: [{ method: 'cash' }],
      });
      expect(cashRefund.status, cashRefund.text).toBe(201);
      const cardSale = await sellAs(asOwner, v, 1, [card(6000)]);
      const cardRefund = await asOwner('POST', `/v1/sales/${cardSale.json.saleId}/refunds`, {
        branchId: mainA,
        idempotencyKey: key(),
        reason: 'Faulty',
        items: [{ lineNo: 1, quantity: 1 }],
        payments: [card(6000, 'RF-C')],
      });
      expect(cardRefund.status, cardRefund.text).toBe(201);

      const totals = await asOwner('GET', `/v1/shifts/${ownerShift.json.id}`);
      expect(totals.json.totals).toMatchObject({
        saleCount: 2,
        refundCount: 2,
        cashSalesCents: 12000,
        cardSalesCents: 6000,
        cashRefundsCents: 6000,
        cardRefundsCents: 6000,
        // 2000 float + 12000 cash taken - 6000 cash paid back
        expectedCashCents: 8000,
      });

      // The cashier's drawer is untouched by the owner's refund.
      const cashierShift = (await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`)).json
        .shift;
      const theirs = await asOwner('GET', `/v1/shifts/${cashierShift.id}`);
      expect(theirs.json.totals.cashRefundsCents).toBe(0);
      expect(theirs.json.totals.expectedCashCents).toBe(18000);

      // Close the owner's shift, counting exactly.
      const closed = await asOwner('POST', `/v1/shifts/${ownerShift.json.id}/close`, {
        countedCents: 8000,
      });
      expect(closed.json).toMatchObject({
        expectedCents: 8000,
        varianceCents: 0,
        reviewRequired: false,
      });
    });
  });

  describe('closing a shift', () => {
    it('is exact when the count matches, and then tells the cashier what was expected', async () => {
      const shift = (await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`)).json.shift;
      const closed = await asCashier('POST', `/v1/shifts/${shift.id}/close`, {
        countedCents: 18000,
      });
      expect(closed.status, closed.text).toBe(200);
      expect(closed.json).toMatchObject({
        countedCents: 18000,
        expectedCents: 18000,
        varianceCents: 0,
        reviewRequired: false,
        forced: false,
      });
      // Now closed, so the cashier may see everything about it.
      const detail = await asCashier('GET', `/v1/shifts/${shift.id}`);
      expect(detail.json).toMatchObject({
        status: 'closed',
        expectedCents: 18000,
        countedCents: 18000,
        varianceCents: 0,
        openingFloatCents: 10000,
      });
      expect(detail.json.totals.expectedCashCents).toBe(18000);
      expect(detail.json.closedByName).toBeTruthy();
      // And they cannot sell again until they open another.
      const v = await makeVariant(1000);
      expect((await sellAs(asCashier, v, 1, [card(1000)])).status).toBe(409);
    });

    it('cannot be closed twice', async () => {
      const shift = (await asCashier('GET', `/v1/shifts?branchId=${mainA}&status=closed`)).json
        .items[0];
      const again = await asCashier('POST', `/v1/shifts/${shift.id}/close`, { countedCents: 1 });
      expect(again.status).toBe(409);
    });

    it('needs a reason for a difference, records it, and flags a large one for review', async () => {
      await asOwner('PATCH', `/v1/registers/${till1}`, { varianceLimitCents: 1000 });
      const opened = await open(asCashier, till1, 5000);
      const v = await makeVariant(2000);
      expect((await sellAs(asCashier, v, 1, [cash(2000)])).status).toBe(201);
      // Expected 7000. Counted 6500: R5.00 short, no reason yet.
      const noReason = await asCashier('POST', `/v1/shifts/${opened.json.id}/close`, {
        countedCents: 6500,
      });
      expect(noReason.status).toBe(400);
      expect(noReason.json.error.message).toMatch(/short/);
      // Still open after the refusal.
      expect((await asCashier('GET', `/v1/shifts/${opened.json.id}`)).json.status).toBe('open');
      const small = await asCashier('POST', `/v1/shifts/${opened.json.id}/close`, {
        countedCents: 6500,
        reason: 'Gave too much change',
      });
      expect(small.status, small.text).toBe(200);
      expect(small.json).toMatchObject({
        expectedCents: 7000,
        varianceCents: -500,
        reviewRequired: false,
      });

      // A bigger miss than the register's limit is flagged.
      const second = await open(asCashier, till1, 5000);
      const big = await asCashier('POST', `/v1/shifts/${second.json.id}/close`, {
        countedCents: 8000,
        reason: 'Found an envelope',
      });
      expect(big.json).toMatchObject({
        expectedCents: 5000,
        varianceCents: 3000,
        reviewRequired: true,
      });
      const detail = await asCashier('GET', `/v1/shifts/${second.json.id}`);
      expect(detail.json).toMatchObject({
        varianceReason: 'Found an envelope',
        reviewRequired: true,
      });
    });

    it('lets a manager close a forgotten shift, with a note, and no one else', async () => {
      const opened = await open(asCashier2, till1, 1000);
      expect(opened.status, opened.text).toBe(201);
      // Another cashier cannot close it.
      expect(
        (await asCashier('POST', `/v1/shifts/${opened.json.id}/close`, { countedCents: 1000 }))
          .status,
      ).toBe(403);
      // A manager must say why.
      const noNote = await asOwner('POST', `/v1/shifts/${opened.json.id}/close`, {
        countedCents: 1000,
      });
      expect(noNote.status).toBe(400);
      const forced = await asOwner('POST', `/v1/shifts/${opened.json.id}/close`, {
        countedCents: 1000,
        note: 'Left without closing',
      });
      expect(forced.status, forced.text).toBe(200);
      expect(forced.json.forced).toBe(true);
    });

    it('rejects a bad count', async () => {
      const opened = await open(asCashier2, till1, 0);
      expect(
        (await asCashier2('POST', `/v1/shifts/${opened.json.id}/close`, { countedCents: -1 }))
          .status,
      ).toBe(400);
      expect((await asCashier2('POST', `/v1/shifts/${opened.json.id}/close`, {})).status).toBe(400);
      expect(
        (
          await asCashier2('POST', `/v1/shifts/${opened.json.id}/close`, {
            countedCents: 0,
            expectedCents: 0,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await asCashier2('POST', `/v1/shifts/00000000-0000-0000-0000-000000000000/close`, {
            countedCents: 0,
          })
        ).status,
      ).toBe(404);
      expect(
        (await asCashier2('POST', `/v1/shifts/${opened.json.id}/close`, { countedCents: 0 }))
          .status,
      ).toBe(200);
    });
  });

  describe('the browser cannot name a shift', () => {
    it('is refused when a sale or refund names one', async () => {
      const opened = await open(asCashier, till1, 0);
      const v = await makeVariant(1000);
      const res = await asCashier('POST', '/v1/sales', {
        branchId: mainA,
        idempotencyKey: key(),
        items: [{ variantId: v, quantity: 1 }],
        payments: [card(1000)],
        shiftId: opened.json.id,
      });
      expect(res.status).toBe(400);
      const sale = await sellAs(asCashier, v, 1, [card(1000)]);
      const refund = await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, {
        branchId: mainA,
        idempotencyKey: key(),
        reason: 'x',
        items: [{ lineNo: 1, quantity: 1 }],
        payments: [card(1000, 'RF-S')],
        shiftId: opened.json.id,
      });
      expect(refund.status).toBe(400);
      expect(
        (
          await asCashier('POST', `/v1/shifts/${opened.json.id}/close`, {
            countedCents: 0,
            reason: 'Float not counted',
          })
        ).status,
      ).toBe(200);
    });
  });

  describe('who may see what', () => {
    it('shows a cashier only their own shifts, and a manager all of them', async () => {
      const mine = await asCashier('GET', `/v1/shifts?branchId=${mainA}&pageSize=100`);
      expect(mine.status).toBe(200);
      const people = new Set(mine.json.items.map((s: any) => s.openedByName));
      expect(people.size).toBe(1);
      const all = await asOwner('GET', `/v1/shifts?branchId=${mainA}&pageSize=100`);
      expect(all.json.total).toBeGreaterThan(mine.json.total);
      expect(new Set(all.json.items.map((s: any) => s.openedByName)).size).toBeGreaterThan(1);

      const someoneElses = all.json.items.find(
        (s: any) => s.openedByName !== mine.json.items[0].openedByName,
      );
      expect((await asCashier('GET', `/v1/shifts/${someoneElses.id}`)).status).toBe(404);
    });

    it('keeps a branch the caller cannot use, and other businesses, out of reach', async () => {
      const any = (await asOwner('GET', `/v1/shifts?branchId=${mainA}`)).json.items[0];
      expect((await asLimited('GET', `/v1/shifts?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/shifts/${any.id}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/shifts/current?branchId=${mainA}`)).status).toBe(404);
      expect((await asRival('GET', `/v1/shifts/${any.id}`)).status).toBe(404);
      expect((await open(asRival, till1, 0)).status).toBe(404);
      expect((await asRival('PATCH', `/v1/registers/${till1}`, { name: 'Hijacked' })).status).toBe(
        404,
      );
      const forged = await call('GET', `/v1/shifts/${any.id}`, {
        token: rival.token,
        business: businessA,
      });
      expect(forged.status).toBeGreaterThanOrEqual(400);
    });

    it('requires a token', async () => {
      expect((await call('GET', `/v1/registers?branchId=${mainA}`)).status).toBe(401);
      expect((await call('POST', '/v1/shifts', { body: {} })).status).toBe(401);
    });

    it('only lets managers edit registers', async () => {
      expect(
        (await asCashier('PATCH', `/v1/registers/${till1}`, { name: 'Mine now' })).status,
      ).toBe(403);
      expect((await asOwner('PATCH', `/v1/registers/${till1}`, { name: 'Till One' })).status).toBe(
        204,
      );
      expect((await asOwner('PATCH', `/v1/registers/${till1}`, {})).status).toBe(400);
      await asOwner('PATCH', `/v1/registers/${till1}`, { name: 'Till 1' });
    });
  });

  describe('history is kept', () => {
    it('never changes or deletes a closed shift, even for the backend', async () => {
      const closed = (await asOwner('GET', `/v1/shifts?branchId=${mainA}&status=closed`)).json
        .items[0];
      const service = serviceClient(local);
      const changeCount = await service
        .from('shifts')
        .update({ counted_cents: 1 })
        .eq('id', closed.id);
      expect(changeCount.error).not.toBeNull();
      const changeFloat = await service
        .from('shifts')
        .update({ opening_float_cents: 1 })
        .eq('id', closed.id);
      expect(changeFloat.error).not.toBeNull();
      const reopen = await service.from('shifts').update({ status: 'open' }).eq('id', closed.id);
      expect(reopen.error).not.toBeNull();
      const del = await service.from('shifts').delete().eq('id', closed.id);
      expect(del.error).not.toBeNull();
    });

    it('is closed to a browser writing straight to the tables', async () => {
      const client = clientFor(local, owner.token);
      const shift = await client.from('shifts').insert({
        business_id: businessA,
        branch_id: mainA,
        register_id: till1,
        opened_by: owner.id,
        opening_float_cents: 1,
      });
      expect(shift.error).not.toBeNull();
      const register = await client.from('registers').insert({
        business_id: businessA,
        branch_id: mainA,
        name: 'Sneaky',
      });
      expect(register.error).not.toBeNull();
    });

    it('records opening, closing and creating in the audit log', async () => {
      const { data, error } = await serviceClient(local)
        .from('audit_log')
        .select('action')
        .eq('business_id', businessA)
        .in('action', ['register.created', 'shift.opened', 'shift.closed', 'register.updated']);
      expect(error).toBeNull();
      const actions = new Set((data ?? []).map((r: any) => r.action));
      expect(actions).toEqual(
        new Set(['register.created', 'shift.opened', 'shift.closed', 'register.updated']),
      );
    });
  });

  describe('switching a register off', () => {
    it('is refused while it is open, and a branch with no active register sells freely again', async () => {
      const opened = await open(asCashier, till1, 0);
      expect((await asOwner('PATCH', `/v1/registers/${till1}`, { isActive: false })).status).toBe(
        409,
      );
      expect(
        (await asCashier('POST', `/v1/shifts/${opened.json.id}/close`, { countedCents: 0 })).status,
      ).toBe(200);

      for (const id of [till1, till2, till3]) {
        expect((await asOwner('PATCH', `/v1/registers/${id}`, { isActive: false })).status).toBe(
          204,
        );
      }
      const current = await asCashier('GET', `/v1/shifts/current?branchId=${mainA}`);
      expect(current.json).toEqual({ required: false, shift: null });
      const v = await makeVariant(1000);
      expect((await sellAs(asCashier, v, 1, [card(1000)])).status).toBe(201);
    });
  });
});
