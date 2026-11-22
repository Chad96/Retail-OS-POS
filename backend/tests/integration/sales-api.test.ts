import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('sales API', () => {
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
  let mainB: string;
  let roles: Record<string, string>;
  let tax: Record<string, string>;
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
  const key = () => `sale_${seq++}_${Math.random().toString(36).slice(2)}_${Date.now()}`;

  async function makeVariant(
    options: {
      price?: number;
      stock?: number;
      tax?: string;
      trackStock?: boolean;
      business?: 'A' | 'B';
      unit?: string;
    } = {},
  ) {
    const send = options.business === 'B' ? asRival : asOwner;
    const taxId =
      options.business === 'B'
        ? (await asRival('GET', '/v1/tax-categories')).json.find(
            (t: any) => t.treatment === 'standard',
          ).id
        : tax[options.tax ?? 'standard'];
    const res = await send('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxId,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: options.price ?? 1000,
      costPriceCents: 400,
      trackStock: options.trackStock ?? true,
      ...(options.unit ? { unit: options.unit } : {}),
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

  const saleBody = (
    items: unknown[],
    payments: unknown[],
    extra: Record<string, unknown> = {},
  ) => ({
    branchId: mainA,
    idempotencyKey: key(),
    items,
    payments,
    ...extra,
  });
  const card = (cents: number, reference = 'AUTH-1') => ({
    method: 'card',
    amountCents: cents,
    reference,
  });
  const cash = (cents: number) => ({ method: 'cash', tenderedCents: cents });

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
      createTestUser(local, 'sa-owner'),
      createTestUser(local, 'sa-cashier'),
      createTestUser(local, 'sa-rival'),
      createTestUser(local, 'sa-limited'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Sales API Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Sales Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    shopA = (await asOwner('POST', '/v1/branches', { name: 'Shop two', code: 'TWO' })).json.id;
    mainA = (await asOwner('GET', '/v1/branches')).json.find((x: any) => x.code === 'MAIN').id;
    mainB = (await asRival('GET', '/v1/branches')).json[0].id;

    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(cashier, 'cashier', true);
    await join(limited, 'manager', false, [shopA]);

    tax = Object.fromEntries(
      (await asOwner('GET', '/v1/tax-categories')).json.map((t: any) => [t.treatment, t.id]),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  describe('ringing up a sale', () => {
    it('prices it, takes the payment and stock, and returns a receipt that can be read back', async () => {
      const v = await makeVariant({ price: 4999, stock: 10 });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 2 }], [cash(10000)]),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json).toMatchObject({
        totalCents: 9998,
        vatCents: 1304,
        roundingCents: 2,
        amountDueCents: 10000,
        changeCents: 0,
        negativeStock: [],
        replayed: false,
      });
      expect(res.json.invoiceNumber).toMatch(/^INV-\d{6}$/);
      expect(await levelOf(v)).toBe(8);

      const detail = await asOwner('GET', `/v1/sales/${res.json.saleId}`);
      expect(detail.status).toBe(200);
      expect(detail.json).toMatchObject({
        id: res.json.saleId,
        invoiceNumber: res.json.invoiceNumber,
        status: 'completed',
        branch: { id: mainA, name: 'Main' },
        itemCount: 1,
        subtotalCents: 9998,
        discountCents: 0,
        totalCents: 9998,
        vatCents: 1304,
        roundingCents: 2,
        amountDueCents: 10000,
        changeCents: 0,
      });
      expect(detail.json.cashierName).toBeTruthy();
      expect(detail.json.items).toHaveLength(1);
      expect(detail.json.items[0]).toMatchObject({
        lineNo: 1,
        variantId: v,
        quantity: 2,
        unitPriceCents: 4999,
        totalCents: 9998,
        vatCents: 1304,
        vatRateBps: 1500,
        taxTreatment: 'standard',
      });
      expect(detail.json.payments).toEqual([
        {
          method: 'cash',
          amountCents: 10000,
          tenderedCents: 10000,
          changeCents: 0,
          reference: null,
        },
      ]);
      // The tax invoice's VAT summary: R86.94 + R13.04 = R99.98.
      expect(detail.json.vatSummary).toEqual([
        {
          rateBps: 1500,
          treatment: 'standard',
          exclusiveCents: 8694,
          vatCents: 1304,
          inclusiveCents: 9998,
        },
      ]);
    });

    it('groups VAT by rate for a basket of mixed items', async () => {
      const standard = await makeVariant({ price: 11500 }); // R115.00 incl. -> R15.00 VAT
      const zero = await makeVariant({ price: 2000, tax: 'zero_rated' });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody(
          [
            { variantId: standard, quantity: 1 },
            { variantId: zero, quantity: 3 },
          ],
          [card(17500)],
        ),
      );
      expect(res.status, res.text).toBe(201);
      const detail = await asOwner('GET', `/v1/sales/${res.json.saleId}`);
      expect(detail.json.vatSummary).toEqual([
        {
          rateBps: 1500,
          treatment: 'standard',
          exclusiveCents: 10000,
          vatCents: 1500,
          inclusiveCents: 11500,
        },
        {
          rateBps: 0,
          treatment: 'zero_rated',
          exclusiveCents: 6000,
          vatCents: 0,
          inclusiveCents: 6000,
        },
      ]);
    });

    it('returns the same sale, with 200, when it is sent again, and sells nothing twice', async () => {
      const v = await makeVariant({ price: 2000, stock: 10 });
      const body = saleBody([{ variantId: v, quantity: 2 }], [card(4000)]);
      const first = await asOwner('POST', '/v1/sales', body);
      const again = await asOwner('POST', '/v1/sales', body);
      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(again.json).toMatchObject({
        replayed: true,
        saleId: first.json.saleId,
        invoiceNumber: first.json.invoiceNumber,
      });
      expect(await levelOf(v)).toBe(8);
    });

    it('lets a sale go through beyond the counted stock and says which items are now negative', async () => {
      const v = await makeVariant({ price: 1000, stock: 1 });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 3 }], [card(3000)]),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.negativeStock).toHaveLength(1);
      expect(res.json.negativeStock[0]).toMatchObject({ variantId: v, quantityAfter: -2 });
      expect(res.json.negativeStock[0].description).toContain('Item');
      expect(await levelOf(v)).toBe(-2);
    });

    it('splits a payment across card and cash and gives change', async () => {
      const v = await makeVariant({ price: 6000 });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [card(2500), cash(4000)]),
      );
      expect(res.json).toMatchObject({ amountDueCents: 6000, changeCents: 500, roundingCents: 0 });
      const detail = await asOwner('GET', `/v1/sales/${res.json.saleId}`);
      expect(detail.json.payments.map((p: any) => [p.method, p.amountCents])).toEqual([
        ['card', 2500],
        ['cash', 3500],
      ]);
    });

    it('sells by weight', async () => {
      const v = await makeVariant({ price: 38999, unit: 'kg', stock: 5 });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 0.35 }], [card(13650)]),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.json.totalCents).toBe(13650);
      expect(await levelOf(v)).toBe(4.65);
    });

    it('records every unique invoice number when many sales are rung up at once', async () => {
      const v = await makeVariant({ price: 100 });
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)])),
        ),
      );
      expect(results.every((r) => r.status === 201)).toBe(true);
      const numbers = results.map((r) => r.json.invoiceNumber as string);
      expect(new Set(numbers).size).toBe(8);
    });
  });

  describe('discounts', () => {
    it('are owner and manager only', async () => {
      const v = await makeVariant({ price: 1000 });
      const withDiscount = (who: typeof asOwner) =>
        who(
          'POST',
          '/v1/sales',
          saleBody(
            [{ variantId: v, quantity: 1, discount: { type: 'percent', value: 10 } }],
            [card(900)],
          ),
        );
      expect((await withDiscount(asCashier)).status).toBe(403);
      const ok = await withDiscount(asOwner);
      expect(ok.status, ok.text).toBe(201);
      expect(ok.json.totalCents).toBe(900);

      const wholeSale = await asCashier(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [card(900)], {
          discount: { type: 'amount', value: 100 },
        }),
      );
      expect(wholeSale.status).toBe(403);
    });

    it('records the reason and shows it on the sale', async () => {
      const v = await makeVariant({ price: 2000 });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [card(1500)], {
          discount: { type: 'amount', value: 500, reason: 'Damaged box' },
        }),
      );
      expect(res.status, res.text).toBe(201);
      const detail = await asOwner('GET', `/v1/sales/${res.json.saleId}`);
      expect(detail.json).toMatchObject({
        discountCents: 500,
        discountReason: 'Damaged box',
        subtotalCents: 2000,
        totalCents: 1500,
      });
      expect(detail.json.items[0].discountCents).toBe(500);
    });
  });

  describe('refusing tampered or invalid requests', () => {
    it('does not accept prices, rates or totals from the browser', async () => {
      const v = await makeVariant({ price: 1000 });
      const attempts: Array<[string, unknown]> = [
        [
          'a price on a line',
          saleBody([{ variantId: v, quantity: 1, unitPriceCents: 1 }], [card(1)]),
        ],
        [
          'a VAT rate on a line',
          saleBody([{ variantId: v, quantity: 1, vatRateBps: 0 }], [card(1000)]),
        ],
        [
          'a total on the sale',
          { ...saleBody([{ variantId: v, quantity: 1 }], [card(1)]), totalCents: 1 },
        ],
        [
          'a subtotal on the sale',
          { ...saleBody([{ variantId: v, quantity: 1 }], [card(1000)]), subtotalCents: 1 },
        ],
        [
          'a cashier id',
          { ...saleBody([{ variantId: v, quantity: 1 }], [card(1000)]), cashierUserId: owner.id },
        ],
        [
          'a business id',
          { ...saleBody([{ variantId: v, quantity: 1 }], [card(1000)]), businessId: businessB },
        ],
        [
          'an invoice number',
          {
            ...saleBody([{ variantId: v, quantity: 1 }], [card(1000)]),
            invoiceNumber: 'INV-000001',
          },
        ],
        [
          'a card payment with extra fields',
          saleBody([{ variantId: v, quantity: 1 }], [{ ...card(1000), approved: true }]),
        ],
      ];
      for (const [label, body] of attempts) {
        const res = await asOwner('POST', '/v1/sales', body);
        expect(res.status, label).toBe(400);
      }
      expect(await levelOf(v)).toBe(0); // nothing was sold
    });

    it('rejects malformed items, quantities, payments and references', async () => {
      const v = await makeVariant({ price: 1000 });
      const line = { variantId: v, quantity: 1 };
      const bad: Array<[string, unknown]> = [
        ['no items', saleBody([], [card(1000)])],
        [
          'too many items',
          saleBody(
            Array.from({ length: 101 }, () => ({ variantId: v, quantity: 1 })),
            [card(1000)],
          ),
        ],
        ['the same item twice', saleBody([line, line], [card(2000)])],
        ['quantity zero', saleBody([{ ...line, quantity: 0 }], [card(1000)])],
        ['negative quantity', saleBody([{ ...line, quantity: -1 }], [card(1000)])],
        ['four decimals', saleBody([{ ...line, quantity: 1.0005 }], [card(1000)])],
        ['quantity as text', saleBody([{ ...line, quantity: '1' }], [card(1000)])],
        ['not a uuid', saleBody([{ variantId: 'abc', quantity: 1 }], [card(1000)])],
        ['short reference', { ...saleBody([line], [card(1000)]), idempotencyKey: 'short' }],
        [
          'bad characters in the reference',
          { ...saleBody([line], [card(1000)]), idempotencyKey: 'has spaces and !!' },
        ],
        [
          'missing reference',
          (() => {
            const b: any = saleBody([line], [card(1000)]);
            delete b.idempotencyKey;
            return b;
          })(),
        ],
        ['no card reference', saleBody([line], [{ method: 'card', amountCents: 1000 }])],
        ['blank card reference', saleBody([line], [card(1000, '   ')])],
        ['unknown method', saleBody([line], [{ method: 'cheque', amountCents: 1000 }])],
        ['cash as text', saleBody([line], [{ method: 'cash', tenderedCents: '1000' }])],
        ['negative cash', saleBody([line], [cash(-5)])],
        ['fractional cash', saleBody([line], [cash(10.5)])],
        [
          'too many payments',
          saleBody(
            [line],
            Array.from({ length: 7 }, () => card(1)),
          ),
        ],
        [
          'bad discount type',
          saleBody([{ ...line, discount: { type: 'free', value: 1 } }], [card(1000)]),
        ],
        [
          'percent over 100',
          saleBody([{ ...line, discount: { type: 'percent', value: 101 } }], [card(1000)]),
        ],
        [
          'fractional amount discount',
          saleBody([{ ...line, discount: { type: 'amount', value: 1.5 } }], [card(1000)]),
        ],
        ['long note', saleBody([line], [card(1000)], { note: 'x'.repeat(501) })],
        ['not an object', ['a', 'sale']],
      ];
      for (const [label, body] of bad) {
        const res = await asOwner('POST', '/v1/sales', body);
        expect(res.status, label).toBe(400);
      }
    });

    it('refuses payments that do not cover the sale, with a clear message', async () => {
      const v = await makeVariant({ price: 5000 });
      const short = await asOwner(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [cash(4000)]),
      );
      expect(short.status).toBe(400);
      expect(short.json.error.message).toContain('short');
      expect(
        (await asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], []))).status,
      ).toBe(400);
      expect(
        (
          await asOwner(
            'POST',
            '/v1/sales',
            saleBody([{ variantId: v, quantity: 1 }], [card(6000)]),
          )
        ).status,
      ).toBe(400);
    });

    it("refuses items that do not exist, are not this business's, or are no longer for sale", async () => {
      const mine = await makeVariant({ price: 100 });
      const theirs = await makeVariant({ price: 100, business: 'B' });
      const sell = (variantId: string) =>
        asOwner('POST', '/v1/sales', saleBody([{ variantId, quantity: 1 }], [card(100)]));
      expect((await sell('00000000-0000-0000-0000-000000000000')).status).toBe(404);
      expect((await sell(theirs)).status).toBe(404);

      const archived = await makeVariant({ price: 100 });
      const product = (await asOwner('GET', `/v1/products?pageSize=100`)).json.items.find(
        (p: any) => p.defaultVariant.id === archived,
      );
      await asOwner('PATCH', `/v1/products/${product.id}`, { isActive: false });
      const res = await sell(archived);
      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain('no longer for sale');
      expect(mine).toBeTruthy();
    });

    it('sells nothing when any line is refused', async () => {
      const good = await makeVariant({ price: 100, stock: 5 });
      const res = await asOwner(
        'POST',
        '/v1/sales',
        saleBody(
          [
            { variantId: good, quantity: 1 },
            { variantId: '00000000-0000-0000-0000-000000000000', quantity: 1 },
          ],
          [card(200)],
        ),
      );
      expect(res.status).toBe(404);
      expect(await levelOf(good)).toBe(5);
    });
  });

  describe('listing and reading sales', () => {
    it("lists a branch's sales newest first, and finds one by invoice number", async () => {
      const v = await makeVariant({ price: 100 });
      const first = (
        await asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)]))
      ).json;
      const second = (
        await asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)]))
      ).json;

      const list = await asOwner('GET', `/v1/sales?branchId=${mainA}&pageSize=100`);
      expect(list.status).toBe(200);
      const ids = list.json.items.map((s: any) => s.id);
      expect(ids.indexOf(second.saleId)).toBeLessThan(ids.indexOf(first.saleId));
      expect(list.json.items[0]).toMatchObject({ branch: { id: mainA, name: 'Main' } });
      expect(list.json.items[0].cashierName).toBeTruthy();

      const found = await asOwner(
        'GET',
        `/v1/sales?branchId=${mainA}&query=${first.invoiceNumber}`,
      );
      expect(found.json.items.map((s: any) => s.id)).toEqual([first.saleId]);
      const wildcard = await asOwner('GET', `/v1/sales?branchId=${mainA}&query=%25`);
      expect(wildcard.json.items).toEqual([]);

      const paged = await asOwner('GET', `/v1/sales?branchId=${mainA}&pageSize=1`);
      expect(paged.json.items).toHaveLength(1);
      expect(paged.json.total).toBeGreaterThan(1);
      const past = await asOwner('GET', `/v1/sales?branchId=${mainA}&pageSize=1&page=99999`);
      expect(past.json.items).toEqual([]);
    });

    it('rejects bad queries and unknown sales', async () => {
      expect((await asOwner('GET', '/v1/sales')).status).toBe(400);
      expect((await asOwner('GET', '/v1/sales?branchId=nope')).status).toBe(400);
      expect((await asOwner('GET', `/v1/sales?branchId=${mainA}&extra=1`)).status).toBe(400);
      expect((await asOwner('GET', '/v1/sales/not-a-uuid')).status).toBe(400);
      expect((await asOwner('GET', '/v1/sales/00000000-0000-0000-0000-000000000000')).status).toBe(
        404,
      );
    });

    it('offers no way to change or delete a sale', async () => {
      const v = await makeVariant({ price: 100 });
      const sale = (
        await asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)]))
      ).json;
      for (const method of ['PATCH', 'PUT', 'DELETE'] as const) {
        const res = await asOwner(
          method,
          `/v1/sales/${sale.saleId}`,
          method === 'DELETE' ? undefined : { totalCents: 1 },
        );
        expect(res.status, method).toBe(404);
      }
      expect((await asOwner('GET', `/v1/sales/${sale.saleId}`)).json.totalCents).toBe(100);
    });
  });

  describe('who may sell, and where', () => {
    it('lets a cashier sell and look at sales, and shows no cost', async () => {
      const v = await makeVariant({ price: 1000, stock: 3 });
      const res = await asCashier(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [card(1000)]),
      );
      expect(res.status, res.text).toBe(201);
      const detail = await asCashier('GET', `/v1/sales/${res.json.saleId}`);
      expect(detail.status).toBe(200);
      expect(detail.text).not.toMatch(/cost/i);
      expect((await asCashier('GET', `/v1/sales?branchId=${mainA}`)).status).toBe(200);
    });

    it('requires a token', async () => {
      const body = saleBody(
        [{ variantId: '00000000-0000-0000-0000-000000000000', quantity: 1 }],
        [card(1)],
      );
      expect((await call('POST', '/v1/sales', { business: businessA, body })).status).toBe(401);
      expect(
        (await call('GET', `/v1/sales?branchId=${mainA}`, { business: businessA })).status,
      ).toBe(401);
    });

    it('respects branch access', async () => {
      const v = await makeVariant({ price: 100 });
      // The limited manager works only in the second branch.
      expect((await asLimited('GET', `/v1/sales?branchId=${mainA}`)).status).toBe(404);
      expect((await asLimited('GET', `/v1/sales?branchId=${shopA}`)).status).toBe(200);
      const denied = await asLimited(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [card(100)]),
      );
      expect(denied.status).toBe(403);
      const ok = await asLimited(
        'POST',
        '/v1/sales',
        saleBody([{ variantId: v, quantity: 1 }], [card(100)], { branchId: shopA }),
      );
      expect(ok.status, ok.text).toBe(201);
      expect((await asLimited('GET', `/v1/sales/${ok.json.saleId}`)).status).toBe(200);

      // A sale made in the first branch does not exist as far as he can tell.
      const elsewhere = (
        await asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)]))
      ).json;
      expect((await asLimited('GET', `/v1/sales/${elsewhere.saleId}`)).status).toBe(404);
    });

    it('never crosses businesses', async () => {
      const v = await makeVariant({ price: 100 });
      const sale = (
        await asOwner('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)]))
      ).json;

      expect((await asRival('GET', `/v1/sales/${sale.saleId}`)).status).toBe(404);
      expect((await asRival('GET', `/v1/sales?branchId=${mainA}`)).status).toBe(404);
      expect(
        (
          await asRival(
            'POST',
            '/v1/sales',
            saleBody([{ variantId: v, quantity: 1 }], [card(100)], { branchId: mainB }),
          )
        ).status,
      ).toBe(404);
      expect(
        (await asRival('POST', '/v1/sales', saleBody([{ variantId: v, quantity: 1 }], [card(100)])))
          .status,
      ).toBe(404);
      const header = await call('GET', `/v1/sales/${sale.saleId}`, {
        token: rival.token,
        business: businessA,
      });
      expect(header.status).toBe(403);
    });
  });
});
