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

/** Phase 5b: cash in and out, payouts, and manager review of a flagged close. */
describe('cash movements and shift review', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;

  let owner: TestUser;
  let manager: TestUser;
  let cashier: TestUser;
  let cashier2: TestUser;
  let rival: TestUser;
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
  const asCashier2 = as(
    () => cashier2,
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
  const key = () => `k_${seq++}_${Math.random().toString(36).slice(2)}_${Date.now()}`;

  async function makeVariant(price = 1000) {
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
    await asOwner('POST', '/v1/stock/adjustments', {
      branchId: mainA,
      variantId,
      quantity: 100,
      reason: 'stock_in',
    });
    return variantId;
  }

  const sellCash = (who: As, variantId: string, price: number) =>
    who('POST', '/v1/sales', {
      branchId: mainA,
      idempotencyKey: key(),
      items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'cash', tenderedCents: price + 100 }],
    });

  const makeRegister = async (name: string, extra: Record<string, unknown> = {}) => {
    const res = await asOwner('POST', '/v1/registers', { branchId: mainA, name, ...extra });
    expect(res.status, res.text).toBe(201);
    return res.json.id as string;
  };
  const open = async (who: As, registerId: string, floatCents: number) => {
    const res = await who('POST', '/v1/shifts', { registerId, openingFloatCents: floatCents });
    expect(res.status, res.text).toBe(201);
    return res.json.id as string;
  };
  const move = (who: As, shiftId: string, kind: string, amountCents: number, reason = 'Because') =>
    who('POST', `/v1/shifts/${shiftId}/movements`, { kind, amountCents, reason });
  const close = (who: As, shiftId: string, countedCents: number, reason?: string) =>
    who('POST', `/v1/shifts/${shiftId}/close`, {
      countedCents,
      ...(reason ? { reason } : {}),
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
    [owner, manager, cashier, cashier2, rival, limited] = await Promise.all([
      createTestUser(local, 'cm-owner'),
      createTestUser(local, 'cm-manager'),
      createTestUser(local, 'cm-cashier'),
      createTestUser(local, 'cm-cashier2'),
      createTestUser(local, 'cm-rival'),
      createTestUser(local, 'cm-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Cash Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Cash Rival', branchName: 'Main', branchCode: 'MAIN' },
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
    await join(cashier2, 'cashier', true);
    await join(limited, 'manager', false, [shopA]);
    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('what cash in and out does to the drawer', () => {
    it('changes what should be in it, and the count then matches', async () => {
      const till = await makeRegister('Till A');
      const shift = await open(asCashier, till, 10000);
      const v = await makeVariant(4999);
      expect((await sellCash(asCashier, v, 4999)).status).toBe(201); // R49.99 -> R50.00 in the drawer

      const cashIn = await move(asCashier, shift, 'cash_in', 2000, 'Float top-up');
      expect(cashIn.status, cashIn.text).toBe(201);
      expect(cashIn.json).toMatchObject({ kind: 'cash_in', amountCents: 2000 });
      expect((await move(asCashier, shift, 'cash_out', 3000, 'Safe drop')).status).toBe(201);
      expect(
        (await move(asCashier, shift, 'payout', 1500, 'Paid the delivery driver')).status,
      ).toBe(201);

      // 10000 float + 5000 sale + 2000 in - 3000 out - 1500 paid out
      const managed = await asOwner('GET', `/v1/shifts/${shift}`);
      expect(managed.json.totals).toMatchObject({
        cashInCents: 2000,
        cashOutCents: 4500,
        expectedCashCents: 12500,
      });
      expect(managed.json.movements.map((m: any) => [m.kind, m.amountCents, m.reason])).toEqual([
        ['cash_in', 2000, 'Float top-up'],
        ['cash_out', 3000, 'Safe drop'],
        ['payout', 1500, 'Paid the delivery driver'],
      ]);
      expect(managed.json.movements[0].recordedByName).toBeTruthy();

      // The cashier can see what they recorded but still not what is expected.
      const blind = await asCashier('GET', `/v1/shifts/${shift}`);
      expect(blind.json.totals).toMatchObject({
        cashInCents: 2000,
        cashOutCents: 4500,
        expectedCashCents: null,
      });
      expect(blind.json.movements).toHaveLength(3);

      const closed = await close(asCashier, shift, 12500);
      expect(closed.json).toMatchObject({ expectedCents: 12500, varianceCents: 0 });
    });

    it('shows a header and the movements on a closed shift, for printing', async () => {
      const shifts = await asOwner('GET', `/v1/shifts?branchId=${mainA}&status=closed`);
      const detail = await asOwner('GET', `/v1/shifts/${shifts.json.items[0].id}`);
      expect(detail.json.header).toMatchObject({
        businessName: 'Cash Co',
        timezone: 'Africa/Johannesburg',
      });
      expect(detail.json.status).toBe('closed');
    });
  });

  describe('recording a movement', () => {
    let till: string;
    let shift: string;
    beforeAll(async () => {
      till = await makeRegister('Till B', { payoutLimitCents: 20000 });
      shift = await open(asCashier, till, 5000);
    });
    afterAll(async () => {
      // Leave the cashier free to open another register in the tests that follow.
      await close(asCashier, shift, 0, 'End of these tests');
    });

    it('needs a reason, a positive amount and a real kind, and accepts no other fields', async () => {
      expect((await move(asCashier, shift, 'cash_in', 1000, '   ')).status).toBe(400);
      expect(
        (
          await asCashier('POST', `/v1/shifts/${shift}/movements`, {
            kind: 'cash_in',
            amountCents: 1000,
          })
        ).status,
      ).toBe(400);
      expect((await move(asCashier, shift, 'cash_in', 0)).status).toBe(400);
      expect((await move(asCashier, shift, 'cash_in', -5)).status).toBe(400);
      expect((await move(asCashier, shift, 'cash_in', 10.5)).status).toBe(400);
      expect((await move(asCashier, shift, 'tip', 100)).status).toBe(400);
      const tamper = await asCashier('POST', `/v1/shifts/${shift}/movements`, {
        kind: 'cash_in',
        amountCents: 100,
        reason: 'x',
        approvedBy: manager.id,
      });
      expect(tamper.status).toBe(400);
      expect((await asCashier('GET', `/v1/shifts/${shift}`)).json.movements).toHaveLength(0);
    });

    it('lets a cashier take money out up to the register limit, and no more', async () => {
      const exactly = await move(asCashier, shift, 'payout', 20000, 'Supplier cash on delivery');
      expect(exactly.status, exactly.text).toBe(201);
      const over = await move(asCashier, shift, 'payout', 20001, 'Too much');
      expect(over.status).toBe(403);
      expect(over.json.error.message).toMatch(/above R200\.00 need a manager/);
      const bigDrop = await move(asCashier, shift, 'cash_out', 50000, 'Big safe drop');
      expect(bigDrop.status).toBe(403);
      // Putting money IN is not limited.
      expect((await move(asCashier, shift, 'cash_in', 50000, 'Float top-up')).status).toBe(201);
    });

    it('lets a manager record a larger payout on that register, and shows who approved it', async () => {
      const big = await move(asManager, shift, 'payout', 30000, 'Paid the landlord');
      expect(big.status, big.text).toBe(201);
      const detail = await asOwner('GET', `/v1/shifts/${shift}`);
      const small = detail.json.movements.find(
        (m: any) => m.reason === 'Supplier cash on delivery',
      );
      const large = detail.json.movements.find((m: any) => m.reason === 'Paid the landlord');
      expect(small.approvedByName).toBeNull();
      expect(large.approvedByName).toBeTruthy();
      expect(large.recordedByName).toBe(large.approvedByName);
    });

    it('uses the limit the register has, and managers can change it', async () => {
      const tight = await makeRegister('Till C', { payoutLimitCents: 5000 });
      const s = await open(asCashier2, tight, 0);
      expect((await move(asCashier2, s, 'payout', 5001)).status).toBe(403);
      expect(
        (await asOwner('PATCH', `/v1/registers/${tight}`, { payoutLimitCents: 10000 })).status,
      ).toBe(204);
      expect((await move(asCashier2, s, 'payout', 5001)).status).toBe(201);
      expect((await close(asCashier2, s, 0, 'Counted after a payout')).status).toBe(200);
    });

    it('keeps people off a register that is not theirs', async () => {
      // Another cashier cannot put cash on this cashier's drawer.
      expect((await move(asCashier2, shift, 'cash_in', 100)).status).toBe(403);
      // A manager who cannot use this branch cannot either.
      const noAccess = await move(asLimited, shift, 'cash_in', 100);
      expect(noAccess.status).toBeGreaterThanOrEqual(400);
      expect(noAccess.status).toBeLessThan(500);
      // Another business sees no such shift.
      expect((await move(asRival, shift, 'cash_in', 100)).status).toBe(404);
      expect(
        (await move(asCashier, '00000000-0000-0000-0000-000000000000', 'cash_in', 100)).status,
      ).toBe(404);
      expect((await call('POST', `/v1/shifts/${shift}/movements`, { body: {} })).status).toBe(401);
    });

    it('is refused once the shift is closed', async () => {
      const closedTill = await makeRegister('Till D');
      const s = await open(asCashier2, closedTill, 1000);
      expect((await close(asCashier2, s, 1000)).status).toBe(200);
      const late = await move(asCashier2, s, 'cash_in', 100);
      expect(late.status).toBe(409);
      expect(late.json.error.message).toMatch(/closed/);
    });

    it('takes turns with closing: a movement is either counted or refused, never lost', async () => {
      const raceTill = await makeRegister('Till E');
      const s = await open(asCashier2, raceTill, 5000);
      const [moved, closed] = await Promise.all([
        move(asCashier2, s, 'cash_in', 1000, 'Racing'),
        // 5000 float: counted 5000 if the movement lost the race, 6000 if it won.
        asCashier2('POST', `/v1/shifts/${s}/close`, {
          countedCents: 5000,
          reason: 'Counted early',
        }),
      ]);
      expect(closed.status, closed.text).toBe(200);
      expect(closed.json.expectedCents).toBe(moved.status === 201 ? 6000 : 5000);
      if (moved.status !== 201) expect(moved.status).toBe(409);
    });
  });

  describe('history is kept', () => {
    it('never changes or deletes a movement, even for the backend', async () => {
      const till = await makeRegister('Till F');
      const s = await open(asCashier, till, 0);
      const made = await move(asCashier, s, 'cash_in', 500);
      const service = serviceClient(local);
      const update = await service
        .from('cash_movements')
        .update({ amount_cents: 1 })
        .eq('id', made.json.movementId);
      expect(update.error).not.toBeNull();
      const del = await service.from('cash_movements').delete().eq('id', made.json.movementId);
      expect(del.error).not.toBeNull();
      expect((await close(asCashier, s, 500)).status).toBe(200);
    });

    it('is closed to a browser writing straight to the table', async () => {
      const shifts = await asOwner('GET', `/v1/shifts?branchId=${mainA}`);
      const insert = await clientFor(local, owner.token).from('cash_movements').insert({
        business_id: businessA,
        branch_id: mainA,
        shift_id: shifts.json.items[0].id,
        kind: 'cash_in',
        amount_cents: 1,
        reason: 'sneaky',
        recorded_by: owner.id,
      });
      expect(insert.error).not.toBeNull();
    });

    it('audits every movement and review', async () => {
      const { data, error } = await serviceClient(local)
        .from('audit_log')
        .select('action')
        .eq('business_id', businessA)
        .in('action', ['cash.recorded']);
      expect(error).toBeNull();
      expect((data ?? []).length).toBeGreaterThan(5);
    });
  });

  describe('reviewing a flagged close', () => {
    /** Opens a shift on a tight register and closes it with a difference beyond the limit. */
    async function flagged(who: As, name: string) {
      const till = await makeRegister(name, { varianceLimitCents: 1000 });
      const s = await open(who, till, 5000);
      const closed = await close(who, s, 9000, 'Found an envelope');
      expect(closed.json).toMatchObject({ varianceCents: 4000, reviewRequired: true });
      return s;
    }

    it('lists what needs review, lets a manager review it once, and records who and why', async () => {
      const s = await flagged(asCashier, 'Review A');
      const pending = await asManager('GET', `/v1/shifts?branchId=${mainA}&needsReview=true`);
      expect(pending.json.items.map((x: any) => x.id)).toContain(s);

      // A cashier cannot review.
      expect(
        (await asCashier('POST', `/v1/shifts/${s}/review`, { note: 'Fine by me' })).status,
      ).toBe(403);

      const reviewed = await asManager('POST', `/v1/shifts/${s}/review`, {
        note: 'Spoke to Thandi, envelope was a tip',
      });
      expect(reviewed.status, reviewed.text).toBe(200);
      expect(reviewed.json).toMatchObject({ shiftId: s, ownShift: false });

      const detail = await asOwner('GET', `/v1/shifts/${s}`);
      expect(detail.json).toMatchObject({
        reviewRequired: true,
        reviewNote: 'Spoke to Thandi, envelope was a tip',
      });
      expect(detail.json.reviewedByName).toBeTruthy();
      expect(detail.json.reviewedAt).toBeTruthy();

      // No longer waiting, and cannot be reviewed twice.
      const after = await asManager('GET', `/v1/shifts?branchId=${mainA}&needsReview=true`);
      expect(after.json.items.map((x: any) => x.id)).not.toContain(s);
      expect((await asOwner('POST', `/v1/shifts/${s}/review`, {})).status).toBe(409);
    });

    it('never changes a review once it is made, even for the backend', async () => {
      const s = await flagged(asCashier2, 'Review B');
      expect((await asManager('POST', `/v1/shifts/${s}/review`, {})).status).toBe(200);
      const service = serviceClient(local);
      const rewrite = await service
        .from('shifts')
        .update({ review_note: 'Changed my mind' })
        .eq('id', s);
      expect(rewrite.error).not.toBeNull();
      const reassign = await service.from('shifts').update({ reviewed_by: owner.id }).eq('id', s);
      expect(reassign.error).not.toBeNull();
    });

    it('refuses a review of a shift that was not flagged, or is still open', async () => {
      const till = await makeRegister('Review C', { varianceLimitCents: 10000 });
      const s = await open(asCashier, till, 1000);
      const stillOpen = await asManager('POST', `/v1/shifts/${s}/review`, {});
      expect(stillOpen.status).toBe(409);
      expect((await close(asCashier, s, 900, 'Small miss')).json.reviewRequired).toBe(false);
      expect((await asManager('POST', `/v1/shifts/${s}/review`, {})).status).toBe(409);
      expect(
        (await asManager('POST', `/v1/shifts/00000000-0000-0000-0000-000000000000/review`, {}))
          .status,
      ).toBe(404);
    });

    it('allows a manager to review a shift they worked themselves, and records that it was their own', async () => {
      const s = await flagged(asOwner, 'Review D');
      const own = await asOwner('POST', `/v1/shifts/${s}/review`, { note: 'My own count' });
      expect(own.status, own.text).toBe(200);
      expect(own.json.ownShift).toBe(true);
      const { data } = await serviceClient(local)
        .from('audit_log')
        .select('metadata')
        .eq('business_id', businessA)
        .eq('action', 'shift.reviewed')
        .eq('entity_id', s);
      expect((data?.[0] as any).metadata.own_shift).toBe(true);
    });

    it('keeps other branches and businesses out of a review', async () => {
      const s = await flagged(asCashier, 'Review E');
      const noAccess = await asLimited('POST', `/v1/shifts/${s}/review`, {});
      expect(noAccess.status).toBeGreaterThanOrEqual(400);
      expect(noAccess.status).toBeLessThan(500);
      expect((await asRival('POST', `/v1/shifts/${s}/review`, {})).status).toBe(404);
      expect(
        (await asManager('POST', `/v1/shifts/${s}/review`, { note: 'x'.repeat(501) })).status,
      ).toBe(400);
      expect((await asManager('POST', `/v1/shifts/${s}/review`, { approved: true })).status).toBe(
        400,
      );
    });
  });
});
