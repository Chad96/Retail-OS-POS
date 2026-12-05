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

/** Phase 4c: refunds (credit notes) and exchanges. */
describe('refunds', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;

  let owner: TestUser;
  let cashier: TestUser;
  let rival: TestUser; // owner of another business
  let limited: TestUser; // manager who can only use the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string;
  let roles: Record<string, string>;
  let taxStandard: string;
  let taxZero: string;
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

  const asOwner = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: owner.token, business: businessA, body });
  const asCashier = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: cashier.token, business: businessA, body });
  const asRival = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: rival.token, business: businessB, body });
  const asLimited = (method: Method, url: string, body?: unknown) =>
    call(method, url, { token: limited.token, business: businessA, body });

  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  const key = () => `ref_${seq++}_${Math.random().toString(36).slice(2)}_${Date.now()}`;

  async function makeVariant(
    options: {
      price?: number;
      stock?: number;
      tax?: 'standard' | 'zero';
      trackStock?: boolean;
    } = {},
  ) {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: options.tax === 'zero' ? taxZero : taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: options.price ?? 1000,
      costPriceCents: 400,
      trackStock: options.trackStock ?? true,
    });
    expect(res.status, res.text).toBe(201);
    const variantId = res.json.variantId as string;
    if (options.stock) {
      const add = await asOwner('POST', '/v1/stock/adjustments', {
        branchId: mainA,
        variantId,
        quantity: options.stock,
        reason: 'stock_in',
      });
      expect(add.status, add.text).toBe(201);
    }
    return variantId;
  }

  const levelOf = async (variantId: string, branchId = mainA) => {
    const res = await asOwner('GET', `/v1/stock?branchId=${branchId}&pageSize=100`);
    return res.json.items.find((i: any) => i.variantId === variantId)?.quantity as number;
  };

  const card = (cents: number, reference = 'AUTH-1') => ({
    method: 'card',
    amountCents: cents,
    reference,
  });
  const cash = (cents: number) => ({ method: 'cash', tenderedCents: cents });

  /** Rings up a sale and returns its id. */
  async function sell(
    items: Array<{ variantId: string; quantity: number; discount?: unknown }>,
    payments: unknown[],
    extra: Record<string, unknown> = {},
  ) {
    const res = await asOwner('POST', '/v1/sales', {
      branchId: mainA,
      idempotencyKey: `sale_${seq++}_${Math.random().toString(36).slice(2)}_${Date.now()}`,
      items,
      payments,
      ...extra,
    });
    expect(res.status, res.text).toBe(201);
    return res.json as {
      saleId: string;
      totalCents: number;
      vatCents: number;
      invoiceNumber: string;
    };
  }

  const refundBody = (
    items: unknown[],
    payments: unknown[],
    extra: Record<string, unknown> = {},
  ) => ({
    branchId: mainA,
    idempotencyKey: key(),
    reason: 'Customer changed their mind',
    items,
    payments,
    ...extra,
  });

  const refund = (
    as: typeof asOwner,
    saleId: string,
    items: unknown[],
    payments: unknown[],
    extra: Record<string, unknown> = {},
  ) => as('POST', `/v1/sales/${saleId}/refunds`, refundBody(items, payments, extra));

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
    [owner, cashier, rival, limited] = await Promise.all([
      createTestUser(local, 'rf-owner'),
      createTestUser(local, 'rf-cashier'),
      createTestUser(local, 'rf-rival'),
      createTestUser(local, 'rf-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Refund Co', vatNumber: '4123456789', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Refund Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    shopA = (await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' })).json.id;
    mainA = (await asOwner('GET', '/v1/branches')).json.find((x: any) => x.code === 'MAIN').id;
    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(cashier, 'cashier', true);
    await join(limited, 'manager', false, [shopA]);
    const taxes = (await asOwner('GET', '/v1/tax-categories')).json;
    taxStandard = taxes.find((t: any) => t.treatment === 'standard').id;
    taxZero = taxes.find((t: any) => t.treatment === 'zero_rated').id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('refunding a whole sale', () => {
    it('gives back exactly what was paid, restocks, numbers the credit note and shows on the sale', async () => {
      const v = await makeVariant({ price: 4999, stock: 10 });
      const sale = await sell([{ variantId: v, quantity: 2 }], [cash(10000)]);
      expect(await levelOf(v)).toBe(8);

      const res = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 2 }],
        [{ method: 'cash' }],
      );
      expect(res.status, res.text).toBe(201);
      // The sale came to R99.98 and was paid R100.00 after cash rounding; the
      // refund is R99.98 (its VAT R13.04) and goes back rounded the same way.
      expect(res.json).toMatchObject({
        saleId: sale.saleId,
        totalCents: 9998,
        vatCents: 1304,
        roundingCents: 2,
        paidOutCents: 10000,
        replayed: false,
      });
      expect(res.json.creditNumber).toMatch(/^CN-\d{6}$/);
      expect(await levelOf(v)).toBe(10);

      const detail = await asOwner('GET', `/v1/sales/${sale.saleId}`);
      expect(detail.json.refundedCents).toBe(9998);
      expect(detail.json.items[0].refundedQuantity).toBe(2);
      expect(detail.json.refunds).toHaveLength(1);
      expect(detail.json.refunds[0]).toMatchObject({
        creditNumber: res.json.creditNumber,
        kind: 'refund',
        totalCents: 9998,
        reason: 'Customer changed their mind',
      });

      const note = await asOwner('GET', `/v1/refunds/${res.json.refundId}`);
      expect(note.status, note.text).toBe(200);
      expect(note.json).toMatchObject({
        creditNumber: res.json.creditNumber,
        invoiceNumber: sale.invoiceNumber,
        totalCents: 9998,
        vatCents: 1304,
        paidOutCents: 10000,
        branch: { id: mainA, name: 'Main' },
      });
      expect(note.json.items[0]).toMatchObject({
        lineNo: 1,
        quantity: 2,
        totalCents: 9998,
        vatCents: 1304,
        vatRateBps: 1500,
        restocked: true,
      });
      expect(note.json.payments).toEqual([{ method: 'cash', amountCents: 10000, reference: null }]);
      expect(note.json.vatSummary).toEqual([
        {
          rateBps: 1500,
          treatment: 'standard',
          exclusiveCents: 8694,
          vatCents: 1304,
          inclusiveCents: 9998,
        },
      ]);
      expect(note.json.receipt.businessName).toBe('Refund Co');

      // The sale list says it has been refunded.
      const list = await asOwner('GET', `/v1/sales?branchId=${mainA}&query=${sale.invoiceNumber}`);
      expect(list.json.items[0]).toMatchObject({ id: sale.saleId, refundedCents: 9998 });
    });

    it('cannot be refunded a second time', async () => {
      const v = await makeVariant({ price: 2000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(2000)]);
      expect(
        (await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], [card(2000, 'RF-1')]))
          .status,
      ).toBe(201);
      const again = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(2000, 'RF-2')],
      );
      expect(again.status).toBe(409);
      expect(again.json.error.message).toMatch(/Only 0 of .* can still be refunded/);
      expect(await levelOf(v)).toBe(5);
    });
  });

  describe('refunding part of a sale', () => {
    it('adds up to exactly what was paid, however it is split', async () => {
      // 3 x R33.33 = R99.99, with VAT, refunded one at a time.
      const v = await makeVariant({ price: 3333, stock: 10 });
      const sale = await sell([{ variantId: v, quantity: 3 }], [card(9999)]);
      expect(sale.totalCents).toBe(9999);
      const one = [{ lineNo: 1, quantity: 1 }];

      // The amount is never the till's to name: the server works it out. The first two
      // go back as cards (the exact amounts are what the server will compute: R33.33 each).
      const first = await refund(asOwner, sale.saleId, one, [card(3333, 'RF-1')]);
      const second = await refund(asOwner, sale.saleId, one, [card(3333, 'RF-2')]);
      expect(first.status, first.text).toBe(201);
      expect(second.status, second.text).toBe(201);
      const third = await refund(asOwner, sale.saleId, one, [card(3333, 'RF-3')]);
      expect(third.status, third.text).toBe(201);

      const total = first.json.totalCents + second.json.totalCents + third.json.totalCents;
      const vat = first.json.vatCents + second.json.vatCents + third.json.vatCents;
      // However the parts fall, they add up to exactly what the customer paid, and
      // the VAT adds up to exactly the VAT on the sale.
      expect(total).toBe(9999);
      expect(vat).toBe(sale.vatCents);
      expect(await levelOf(v)).toBe(10);

      const detail = await asOwner('GET', `/v1/sales/${sale.saleId}`);
      expect(detail.json.refundedCents).toBe(9999);
      expect(detail.json.items[0].refundedQuantity).toBe(3);
      expect(detail.json.refunds).toHaveLength(3);
    });

    it('splits an amount that does not divide evenly without losing or inventing a cent', async () => {
      // 3 x R10.00 less R10.00 = R20.00: three units cannot share 2000 cents equally.
      const v = await makeVariant({ price: 1000, stock: 10 });
      const sale = await sell(
        [{ variantId: v, quantity: 3, discount: { type: 'amount', value: 1000 } }],
        [card(2000)],
      );
      expect(sale.totalCents).toBe(2000);
      const parts: number[] = [];
      let vat = 0;
      for (let n = 1; n <= 3; n++) {
        const res = await refund(
          asOwner,
          sale.saleId,
          [{ lineNo: 1, quantity: 1 }],
          [{ method: 'cash' }],
        );
        expect(res.status, res.text).toBe(201);
        parts.push(res.json.totalCents);
        vat += res.json.vatCents;
      }
      // Worked cumulatively: round(2000 x 1/3) = 667, round(2000 x 2/3) = 1333, then the rest.
      expect(parts).toEqual([667, 666, 667]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(2000);
      expect(vat).toBe(sale.vatCents);
      expect(await levelOf(v)).toBe(10);
    });

    it('refuses more than was sold and says how much is left', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 3 }], [cash(3000)]);
      expect(
        (await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 2 }], [{ method: 'cash' }]))
          .status,
      ).toBe(201);
      const tooMany = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 2 }],
        [{ method: 'cash' }],
      );
      expect(tooMany.status).toBe(409);
      expect(tooMany.json.error.message).toMatch(/Only 1 of/);
      expect(await levelOf(v)).toBe(4);
    });

    it("shares a sale's discount: the refund is what the customer actually paid for the line", async () => {
      const a = await makeVariant({ price: 6000, stock: 5 });
      const b = await makeVariant({ price: 4000, stock: 5 });
      // R100 of goods less 10% = R90.00, shared across the lines (R54.00 and R36.00).
      const sale = await sell(
        [
          { variantId: a, quantity: 1 },
          { variantId: b, quantity: 1 },
        ],
        [card(9000)],
        { discount: { type: 'percent', value: 10, reason: 'Regular' } },
      );
      const res = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(5400, 'RF-D')],
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.totalCents).toBe(5400);
    });

    it('sells by weight and refunds part of a weight', async () => {
      const v = await makeVariant({ price: 10000, stock: 20 });
      const sale = await sell([{ variantId: v, quantity: 2.5 }], [card(25000)]);
      const res = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 0.5 }],
        [card(5000, 'RF-W')],
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.totalCents).toBe(5000);
      expect(await levelOf(v)).toBe(18);
    });
  });

  describe('how the money goes back', () => {
    it('rounds a cash-only refund to 5 cents, but not when a card is involved', async () => {
      const v = await makeVariant({ price: 1001, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(1001)]);
      const cashOnly = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [{ method: 'cash' }],
      );
      expect(cashOnly.json).toMatchObject({
        totalCents: 1001,
        roundingCents: -1,
        paidOutCents: 1000,
      });
    });

    it('only goes back to a card up to what was paid by card, less card refunds already made', async () => {
      const v = await makeVariant({ price: 5000, stock: 5 });
      const split = await sell([{ variantId: v, quantity: 2 }], [card(3000), cash(7000)]);
      // R100.00 sale: R30.00 on a card, R70.00 in cash.
      const over = await refund(
        asOwner,
        split.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(5000, 'RF-X')],
      );
      expect(over.status).toBe(409);
      expect(over.json.error.message).toMatch(/Only 3000 cents can still go back to a card/);

      const part = await refund(
        asOwner,
        split.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(3000, 'RF-1'), { method: 'cash' }],
      );
      expect(part.status, part.text).toBe(201);
      const second = await refund(
        asOwner,
        split.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1, 'RF-2'), { method: 'cash' }],
      );
      expect(second.status).toBe(409);

      const note = await asOwner('GET', `/v1/refunds/${part.json.refundId}`);
      expect(note.json.payments).toEqual([
        { method: 'card', amountCents: 3000, reference: 'RF-1' },
        { method: 'cash', amountCents: 2000, reference: null },
      ]);
    });

    it('refuses a card refund on a sale that was paid in cash', async () => {
      const v = await makeVariant({ price: 2000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [cash(2000)]);
      const res = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(2000, 'RF-C')],
      );
      expect(res.status).toBe(409);
    });

    it('needs the terminal reference, and a payout that adds up', async () => {
      const v = await makeVariant({ price: 2000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 2 }], [card(4000)]);
      const line = [{ lineNo: 1, quantity: 1 }];
      const noReference = await refund(asOwner, sale.saleId, line, [
        { method: 'card', amountCents: 2000, reference: '  ' },
      ]);
      expect(noReference.status).toBe(400);
      const nothing = await refund(asOwner, sale.saleId, line, []);
      expect(nothing.status).toBe(400);
      expect(nothing.json.error.message).toMatch(/not fully paid out/);
      const short = await refund(asOwner, sale.saleId, line, [card(1500, 'RF-S')]);
      expect(short.status).toBe(400);
      const cashNotNeeded = await refund(asOwner, sale.saleId, line, [
        card(2000, 'RF-N'),
        { method: 'cash' },
      ]);
      expect(cashNotNeeded.status).toBe(400);
      const tooMuchCard = await refund(asOwner, sale.saleId, line, [card(2500, 'RF-M')]);
      expect(tooMuchCard.status).toBe(400);
      // None of those moved any stock.
      expect(await levelOf(v)).toBe(3);
    });
  });

  describe('stock', () => {
    it('puts returned items back, unless they are damaged, and ignores items that keep no stock', async () => {
      const kept = await makeVariant({ price: 1000, stock: 5 });
      const damaged = await makeVariant({ price: 1000, stock: 5 });
      const untracked = await makeVariant({ price: 1000, trackStock: false });
      const sale = await sell(
        [
          { variantId: kept, quantity: 2 },
          { variantId: damaged, quantity: 2 },
          { variantId: untracked, quantity: 1 },
        ],
        [card(5000)],
      );
      expect(await levelOf(kept)).toBe(3);
      expect(await levelOf(damaged)).toBe(3);

      const res = await refund(
        asOwner,
        sale.saleId,
        [
          { lineNo: 1, quantity: 2 },
          { lineNo: 2, quantity: 2, restock: false },
          { lineNo: 3, quantity: 1 },
        ],
        [card(5000, 'RF-ST')],
      );
      expect(res.status, res.text).toBe(201);
      expect(await levelOf(kept)).toBe(5);
      expect(await levelOf(damaged)).toBe(3); // not put back on the shelf

      const note = await asOwner('GET', `/v1/refunds/${res.json.refundId}`);
      expect(note.json.items.map((i: any) => i.restocked)).toEqual([true, false, false]);
    });

    it('puts the stock back at the branch where the goods came in', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const res = await asOwner(
        'POST',
        `/v1/sales/${sale.saleId}/refunds`,
        refundBody([{ lineNo: 1, quantity: 1 }], [card(1000, 'RF-B')], { branchId: shopA }),
      );
      expect(res.status, res.text).toBe(201);
      expect(await levelOf(v, mainA)).toBe(4);
      expect(await levelOf(v, shopA)).toBe(1);
    });
  });

  describe('retries and races', () => {
    it('returns the same refund, with 200, when it is sent again, and refunds nothing twice', async () => {
      const v = await makeVariant({ price: 2000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(2000)]);
      const body = refundBody([{ lineNo: 1, quantity: 1 }], [card(2000, 'RF-R')]);
      const first = await asOwner('POST', `/v1/sales/${sale.saleId}/refunds`, body);
      const again = await asOwner('POST', `/v1/sales/${sale.saleId}/refunds`, body);
      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(again.json).toMatchObject({
        replayed: true,
        refundId: first.json.refundId,
        creditNumber: first.json.creditNumber,
      });
      expect(await levelOf(v)).toBe(5);
    });

    it('lets only one of two people refund the same item at the same moment', async () => {
      const v = await makeVariant({ price: 2000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(2000)]);
      const results = await Promise.all([
        refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], [card(2000, 'RF-A')]),
        refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], [card(2000, 'RF-B')]),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await levelOf(v)).toBe(5);
    });

    it('gives every credit note its own number, in order, apart from invoice numbers', async () => {
      const v = await makeVariant({ price: 1000, stock: 10 });
      const sale = await sell([{ variantId: v, quantity: 3 }], [card(3000)]);
      const numbers: number[] = [];
      for (let n = 1; n <= 3; n++) {
        const res = await refund(
          asOwner,
          sale.saleId,
          [{ lineNo: 1, quantity: 1 }],
          [card(1000, `RF-N${n}`)],
        );
        expect(res.status, res.text).toBe(201);
        numbers.push(Number(res.json.creditNumber.slice(3)));
      }
      expect(numbers[1]).toBe(numbers[0]! + 1);
      expect(numbers[2]).toBe(numbers[1]! + 1);
    });
  });

  describe('exchanges', () => {
    it('are refunds marked as exchanges, with a note of what they were for', async () => {
      const v = await makeVariant({ price: 2000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [cash(2000)]);
      const res = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [{ method: 'cash' }],
        {
          kind: 'exchange',
          reason: 'Wrong size',
          note: 'Exchanged for a larger one',
        },
      );
      expect(res.status, res.text).toBe(201);
      const note = await asOwner('GET', `/v1/refunds/${res.json.refundId}`);
      expect(note.json).toMatchObject({
        kind: 'exchange',
        reason: 'Wrong size',
        note: 'Exchanged for a larger one',
      });
    });
  });

  describe('refusing tampered or invalid requests', () => {
    it('does not accept amounts, totals or other unknown fields', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const pay = [card(1000, 'RF-T')];
      expect(
        (await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1, totalCents: 1 }], pay))
          .status,
      ).toBe(400);
      expect(
        (await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], pay, { totalCents: 1 }))
          .status,
      ).toBe(400);
      expect(
        (
          await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], pay, {
            processedBy: cashier.id,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await refund(
            asOwner,
            sale.saleId,
            [{ lineNo: 1, quantity: 1 }],
            [{ method: 'cash', amountCents: 5 }],
          )
        ).status,
      ).toBe(400);
    });

    it('rejects a missing reason, empty or repeated lines, bad quantities and unknown lines', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 2 }], [card(2000)]);
      const pay = [{ method: 'cash' }];
      expect(
        (await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], pay, { reason: '   ' }))
          .status,
      ).toBe(400);
      expect((await refund(asOwner, sale.saleId, [], pay)).status).toBe(400);
      expect(
        (
          await refund(
            asOwner,
            sale.saleId,
            [
              { lineNo: 1, quantity: 1 },
              { lineNo: 1, quantity: 1 },
            ],
            pay,
          )
        ).status,
      ).toBe(400);
      expect((await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 0 }], pay)).status).toBe(
        400,
      );
      expect((await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: -1 }], pay)).status).toBe(
        400,
      );
      expect(
        (await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 0.0005 }], pay)).status,
      ).toBe(400);
      expect((await refund(asOwner, sale.saleId, [{ lineNo: 9, quantity: 1 }], pay)).status).toBe(
        404,
      );
      expect(
        (
          await refund(asOwner, sale.saleId, [{ lineNo: 1, quantity: 1 }], pay, {
            idempotencyKey: 'short',
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await refund(
            asOwner,
            '00000000-0000-0000-0000-000000000000',
            [{ lineNo: 1, quantity: 1 }],
            pay,
          )
        ).status,
      ).toBe(404);
    });
  });

  describe('who may refund, and where', () => {
    it('is for owners and managers only, though a cashier can read a credit note', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 2 }], [card(2000)]);
      const denied = await refund(
        asCashier,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1000, 'RF-K')],
      );
      expect(denied.status).toBe(403);
      expect(await levelOf(v)).toBe(3);

      const made = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1000, 'RF-K')],
      );
      const read = await asCashier('GET', `/v1/refunds/${made.json.refundId}`);
      expect(read.status).toBe(200);
      expect(read.json.creditNumber).toBe(made.json.creditNumber);
    });

    it('respects branch access', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 2 }], [card(2000)]);
      // The limited manager may refund, but only at the branch they can use.
      const wrongBranch = await asLimited(
        'POST',
        `/v1/sales/${sale.saleId}/refunds`,
        refundBody([{ lineNo: 1, quantity: 1 }], [card(1000, 'RF-L')]),
      );
      expect(wrongBranch.status).toBeGreaterThanOrEqual(400);
      expect(wrongBranch.status).toBeLessThan(500);
      expect(await levelOf(v)).toBe(3);

      const made = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1000, 'RF-L2')],
      );
      expect((await asLimited('GET', `/v1/refunds/${made.json.refundId}`)).status).toBe(404);
    });

    it('never crosses businesses', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 2 }], [card(2000)]);
      const made = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1000, 'RF-V')],
      );

      const theirBranch = (await asRival('GET', '/v1/branches')).json[0].id;
      const attempt = await asRival(
        'POST',
        `/v1/sales/${sale.saleId}/refunds`,
        refundBody([{ lineNo: 1, quantity: 1 }], [card(1000, 'RF-V2')], { branchId: theirBranch }),
      );
      expect(attempt.status).toBe(404);
      expect((await asRival('GET', `/v1/refunds/${made.json.refundId}`)).status).toBe(404);
      const forged = await call('GET', `/v1/refunds/${made.json.refundId}`, {
        token: rival.token,
        business: businessA,
      });
      expect(forged.status).toBeGreaterThanOrEqual(400);
      expect(await levelOf(v)).toBe(4);
    });

    it('requires a token', async () => {
      expect((await call('GET', '/v1/refunds/00000000-0000-0000-0000-000000000000')).status).toBe(
        401,
      );
    });
  });

  describe('history is kept', () => {
    it('offers no way to change or delete a refund, even to the backend', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const made = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1000, 'RF-I')],
      );
      const service = serviceClient(local);

      const update = await service
        .from('refunds')
        .update({ total_cents: 1 })
        .eq('id', made.json.refundId);
      expect(update.error).not.toBeNull();
      const del = await service.from('refunds').delete().eq('id', made.json.refundId);
      expect(del.error).not.toBeNull();
      const items = await service.from('refund_items').delete().eq('refund_id', made.json.refundId);
      expect(items.error).not.toBeNull();
      const pays = await service
        .from('refund_payments')
        .update({ amount_cents: 1 })
        .eq('refund_id', made.json.refundId);
      expect(pays.error).not.toBeNull();

      for (const [method, url] of [
        ['PATCH', `/v1/refunds/${made.json.refundId}`],
        ['PUT', `/v1/refunds/${made.json.refundId}`],
        ['DELETE', `/v1/refunds/${made.json.refundId}`],
      ] as const) {
        const res = await asOwner(method, url, {});
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).not.toBe(500);
      }
    });

    it('is closed to a browser writing straight to the tables', async () => {
      const client = clientFor(local, owner.token);
      const insert = await client.from('refunds').insert({
        business_id: businessA,
        branch_id: mainA,
        sale_id: '00000000-0000-0000-0000-000000000000',
        credit_number: 'CN-999999',
        credit_seq: 999999,
        processed_by: owner.id,
        reason: 'sneaky',
        item_count: 1,
        total_cents: 1,
        vat_cents: 0,
        paid_out_cents: 1,
        idempotency_key: 'sneaky-sneaky-1',
      });
      expect(insert.error).not.toBeNull();
    });

    it('records who refunded what and why in the audit log', async () => {
      const v = await makeVariant({ price: 1000, stock: 5 });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const made = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(1000, 'RF-AU')],
        {
          reason: 'Faulty zip',
        },
      );
      const { data, error } = await serviceClient(local)
        .from('audit_log')
        .select('action, actor_user_id, metadata')
        .eq('business_id', businessA)
        .eq('entity_id', made.json.refundId);
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      expect(data?.[0]).toMatchObject({ action: 'sale.refunded', actor_user_id: owner.id });
      expect((data?.[0] as any).metadata).toMatchObject({
        credit_number: made.json.creditNumber,
        invoice_number: sale.invoiceNumber,
        total_cents: 1000,
        reason: 'Faulty zip',
      });
    });
  });

  describe('zero-rated goods', () => {
    it('are refunded with no VAT', async () => {
      const v = await makeVariant({ price: 2000, stock: 5, tax: 'zero' });
      const sale = await sell([{ variantId: v, quantity: 1 }], [card(2000)]);
      const res = await refund(
        asOwner,
        sale.saleId,
        [{ lineNo: 1, quantity: 1 }],
        [card(2000, 'RF-Z')],
      );
      expect(res.json).toMatchObject({ totalCents: 2000, vatCents: 0 });
    });
  });
});
