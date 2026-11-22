import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  clientFor,
  createBusinessFor,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

/**
 * Checkout at the DATABASE level: the money arithmetic (VAT, discounts, cash
 * rounding), payments, stock, gap-free invoice numbers, idempotency and
 * immutability. The browser never supplies a price or a total, so these are the
 * rules every sale lives or dies by.
 */
describe('sales database', () => {
  let local: LocalSupabase;
  let service: SupabaseClient;
  let alice: TestUser; // owner of A
  let bob: TestUser; // owner of B
  let cara: TestUser; // cashier in A (all branches)
  let dan: TestUser; // manager in A, limited to the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string;
  let mainB: string;
  let taxA: Record<string, string>;
  let taxB: Record<string, string>;
  let caraDb: SupabaseClient;
  let bobDb: SupabaseClient;
  let danDb: SupabaseClient;
  let aliceDb: SupabaseClient;

  const rpc = (fn: string, args: Record<string, unknown>) => service.rpc(fn, args);
  const key = () => `sale-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const sku = () => `SL-${Math.random().toString(36).slice(2, 10)}`;

  const taxIds = async (business: string) => {
    const { data } = await service
      .from('tax_categories')
      .select('id, treatment')
      .eq('business_id', business);
    return Object.fromEntries(
      (data as Array<{ id: string; treatment: string }>).map((t) => [t.treatment, t.id]),
    );
  };

  const newVariant = async (
    options: {
      price?: number;
      cost?: number;
      tax?: 'standard' | 'zero_rated' | 'exempt';
      trackStock?: boolean;
      unit?: string;
      business?: string;
      actor?: TestUser;
    } = {},
  ) => {
    const business = options.business ?? businessA;
    const taxes = business === businessA ? taxA : taxB;
    const { data, error } = await rpc('create_product', {
      p_actor: (options.actor ?? alice).id,
      p_business_id: business,
      p_name: `Item ${Math.random().toString(36).slice(2, 6)}`,
      p_description: null,
      p_category_id: null,
      p_tax_category_id: taxes[options.tax ?? 'standard'],
      p_unit: options.unit ?? 'each',
      p_track_stock: options.trackStock ?? true,
      p_sku: sku(),
      p_variant_name: '',
      p_selling_price_cents: options.price ?? 1000,
      p_cost_price_cents: options.cost ?? 400,
      p_barcodes: [],
    });
    expect(error).toBeNull();
    return (data as { variant_id: string }).variant_id;
  };

  const stock = (variant: string, quantity: number, branch = mainA) =>
    rpc('record_stock_movement', {
      p_actor: alice.id,
      p_business_id: businessA,
      p_branch_id: branch,
      p_variant_id: variant,
      p_delta: quantity,
      p_reason: 'stock_in',
      p_note: null,
    });

  const level = async (variant: string, branch = mainA) => {
    const { data } = await service
      .from('stock_levels')
      .select('quantity')
      .eq('variant_id', variant)
      .eq('branch_id', branch)
      .maybeSingle();
    return data ? Number((data as { quantity: string }).quantity) : 0;
  };

  type Line = { variantId: string; quantity: number; discount?: { type: string; value: number } };
  type Payment = Record<string, unknown>;
  const cash = (cents: number): Payment => ({ method: 'cash', tenderedCents: cents });
  const card = (cents: number, reference = 'AUTH-1234'): Payment => ({
    method: 'card',
    amountCents: cents,
    reference,
  });

  const sell = (
    items: Line[],
    payments: Payment[],
    options: {
      actor?: TestUser;
      business?: string;
      branch?: string;
      key?: string;
      discount?: unknown;
      note?: string | null;
    } = {},
  ) =>
    rpc('create_sale', {
      p_actor: (options.actor ?? alice).id,
      p_business_id: options.business ?? businessA,
      p_branch_id: options.branch ?? mainA,
      p_key: options.key ?? key(),
      p_items: items,
      p_discount: options.discount ?? null,
      p_payments: payments,
      p_note: options.note ?? null,
    });

  const saleOf = async (id: string) =>
    (await service.from('sales').select('*').eq('id', id).single()).data as Record<string, any>;
  const itemsOf = async (id: string) =>
    (await service.from('sale_items').select('*').eq('sale_id', id).order('line_no')).data as Array<
      Record<string, any>
    >;

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    [alice, bob, cara, dan] = await Promise.all([
      createTestUser(local, 'sl-alice'),
      createTestUser(local, 'sl-bob'),
      createTestUser(local, 'sl-cara'),
      createTestUser(local, 'sl-dan'),
    ]);
    businessA = await createBusinessFor(local, alice, 'Sales Alpha');
    businessB = await createBusinessFor(local, bob, 'Sales Bravo');
    taxA = await taxIds(businessA);
    taxB = await taxIds(businessB);

    const branchOf = async (business: string) =>
      (
        (await service.from('branches').select('id').eq('business_id', business).single()).data as {
          id: string;
        }
      ).id;
    mainA = await branchOf(businessA);
    mainB = await branchOf(businessB);
    shopA = (
      (
        await service
          .from('branches')
          .insert({ business_id: businessA, name: 'Shop two', code: 'TWO' })
          .select('id')
          .single()
      ).data as { id: string }
    ).id;

    const roleId = async (key: string) =>
      (
        (
          await service
            .from('roles')
            .select('id')
            .eq('business_id', businessA)
            .eq('key', key)
            .single()
        ).data as {
          id: string;
        }
      ).id;
    await service.from('memberships').insert({
      business_id: businessA,
      user_id: cara.id,
      role_id: await roleId('cashier'),
      all_branches: true,
    });
    const danMembership = await service
      .from('memberships')
      .insert({
        business_id: businessA,
        user_id: dan.id,
        role_id: await roleId('manager'),
        all_branches: false,
      })
      .select('id')
      .single();
    const limited = await service.from('membership_branches').insert({
      business_id: businessA,
      membership_id: (danMembership.data as { id: string }).id,
      branch_id: shopA,
    });
    expect(limited.error).toBeNull();

    aliceDb = clientFor(local, alice.token);
    caraDb = clientFor(local, cara.token);
    bobDb = clientFor(local, bob.token);
    danDb = clientFor(local, dan.token);
  });

  describe('prices, VAT and totals (computed by the database)', () => {
    it('prices the sale itself, takes VAT out of the inclusive price and snapshots the line', async () => {
      const v = await newVariant({ price: 4999 });
      await stock(v, 10);
      const { data, error } = await sell([{ variantId: v, quantity: 2 }], [cash(10000)]);
      expect(error).toBeNull();

      // 2 x R49.99 = R99.98; the VAT inside it is 9998 x 15/115 = 1304.09 -> 1304.
      const sale = await saleOf(data.saleId);
      expect(sale).toMatchObject({
        subtotal_cents: 9998,
        discount_cents: 0,
        total_cents: 9998,
        vat_cents: 1304,
        rounding_cents: 2, // all cash: R99.98 is taken as R100.00
        amount_due_cents: 10000,
        change_cents: 0,
        item_count: 1,
        status: 'completed',
      });
      const [line] = await itemsOf(data.saleId);
      expect(line).toMatchObject({
        variant_id: v,
        quantity: 2,
        unit_price_cents: 4999,
        gross_cents: 9998,
        total_cents: 9998,
        vat_cents: 1304,
        vat_rate_bps: 1500,
        tax_treatment: 'standard',
        tax_category_name: 'Standard rate',
        tracks_stock: true,
      });
      expect(line?.description).toContain('Item');
      expect(line?.sku).toBeTruthy();
    });

    it('works out VAT line by line, with zero-rated and exempt items carrying none', async () => {
      const standard = await newVariant({ price: 199 }); // 3 x 1.99 = 5.97 -> VAT 0.78
      const zero = await newVariant({ price: 1799, tax: 'zero_rated' });
      const exempt = await newVariant({ price: 500, tax: 'exempt' });
      const { data } = await sell(
        [
          { variantId: standard, quantity: 3 },
          { variantId: zero, quantity: 1 },
          { variantId: exempt, quantity: 2 },
        ],
        [card(597 + 1799 + 1000)],
      );
      const lines = await itemsOf(data.saleId);
      expect(
        lines.map((l) => [l.total_cents, l.vat_cents, l.vat_rate_bps, l.tax_treatment]),
      ).toEqual([
        [597, 78, 1500, 'standard'],
        [1799, 0, 0, 'zero_rated'],
        [1000, 0, 0, 'exempt'],
      ]);
      expect(data.totalCents).toBe(3396);
      expect(data.vatCents).toBe(78); // the total is the sum of the lines
    });

    it('prices weighed items by their decimal quantity, rounding half up', async () => {
      const biltong = await newVariant({ price: 38999, unit: 'kg' });
      const { data } = await sell([{ variantId: biltong, quantity: 0.35 }], [card(13650)]);
      // 389.99 x 0.35 = 136.4965 -> R136.50
      const [line] = await itemsOf(data.saleId);
      expect(line).toMatchObject({ quantity: 0.35, gross_cents: 13650, total_cents: 13650 });
    });

    it('never uses a price, rate or total supplied by the caller', async () => {
      const v = await newVariant({ price: 1000 });
      const { data } = await rpc('create_sale', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_branch_id: mainA,
        p_key: key(),
        // Extra fields a hostile client might add are simply ignored.
        p_items: [{ variantId: v, quantity: 1, unitPriceCents: 1, vatRateBps: 0, totalCents: 1 }],
        p_discount: null,
        p_payments: [card(1000)],
        p_note: null,
      });
      expect(data.totalCents).toBe(1000);
      const [line] = await itemsOf(data.saleId);
      expect(line).toMatchObject({ unit_price_cents: 1000, vat_rate_bps: 1500 });
    });

    it('keeps old sales unchanged when the catalogue changes later', async () => {
      const v = await newVariant({ price: 2000 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(2000)]);
      await rpc('update_variant', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_variant_id: v,
        p_patch: { selling_price_cents: 9999, name: 'Renamed' },
      });
      await service
        .from('products')
        .update({ name: 'Totally new name' })
        .eq(
          'id',
          (
            (await service.from('product_variants').select('product_id').eq('id', v).single())
              .data as {
              product_id: string;
            }
          ).product_id,
        );
      const [line] = await itemsOf(data.saleId);
      expect(line).toMatchObject({ unit_price_cents: 2000, total_cents: 2000 });
      expect(line?.description).not.toContain('Totally new name');
    });

    it('records what each line cost, visible only with the cost permission', async () => {
      const v = await newVariant({ price: 1000, cost: 612 });
      const { data } = await sell([{ variantId: v, quantity: 3 }], [card(3000)]);
      const [line] = await itemsOf(data.saleId);
      const costs = await service
        .from('sale_item_costs')
        .select('unit_cost_cents')
        .eq('sale_item_id', line?.id);
      expect(costs.data).toEqual([{ unit_cost_cents: 612 }]);

      const asOwner = await aliceDb
        .from('sale_item_costs')
        .select('unit_cost_cents')
        .eq('sale_item_id', line?.id);
      expect(asOwner.data).toHaveLength(1);
      const asCashier = await caraDb
        .from('sale_item_costs')
        .select('unit_cost_cents')
        .eq('sale_item_id', line?.id);
      expect(asCashier.data).toEqual([]);
    });

    it('refuses a total that cannot be right: constraints back the arithmetic', async () => {
      const v = await newVariant({ price: 1000 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const bad = await service.from('sales').insert({
        business_id: businessA,
        branch_id: mainA,
        invoice_number: 'X-1',
        invoice_seq: 999999,
        cashier_user_id: alice.id,
        item_count: 1,
        subtotal_cents: 1000,
        total_cents: 1000,
        vat_cents: 130,
        amount_due_cents: 5, // does not equal total + rounding
        idempotency_key: key(),
      });
      expect(bad.error).not.toBeNull();
      expect(data.saleId).toBeTruthy();
    });
  });

  describe('agreeing with the till (shared pricing vectors)', () => {
    // The browser shows a preview total before a sale. These are the baskets both
    // sides are held to (see frontend/src/core/pricing/cart.test.js).
    const fixture = JSON.parse(
      readFileSync(
        join(import.meta.dirname, '../../../tests/fixtures/pricing-vectors.json'),
        'utf8',
      ),
    ) as {
      cases: Array<{
        name: string;
        lines: Array<{
          priceCents: number;
          quantity: number;
          tax?: 'standard' | 'zero_rated' | 'exempt';
          discount?: { type: string; value: number };
        }>;
        discount?: { type: string; value: number };
        expected: {
          lines: Array<{ gross: number; discount: number; total: number; vat: number }>;
          subtotal: number;
          discount: number;
          total: number;
          vat: number;
        };
      }>;
    };

    it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
      const items: Line[] = [];
      for (const line of c.lines) {
        const variantId = await newVariant({
          price: line.priceCents,
          tax: line.tax,
          trackStock: false,
        });
        items.push({
          variantId,
          quantity: line.quantity,
          ...(line.discount ? { discount: line.discount } : {}),
        });
      }
      const { data, error } = await sell(items, [cash(9_999_999_999)], {
        discount: c.discount ?? null,
      }).then(async (first) =>
        // A one or two cent basket rounds to nothing due; it is paid with no cash.
        first.error?.message.includes('Nothing is due after rounding')
          ? sell(items, [cash(0)], { discount: c.discount ?? null })
          : first,
      );
      expect(error, JSON.stringify(error)).toBeNull();
      const lines = await itemsOf(data.saleId);
      expect(
        lines.map((l) => ({
          gross: Number(l.gross_cents),
          discount: Number(l.discount_cents),
          total: Number(l.total_cents),
          vat: Number(l.vat_cents),
        })),
      ).toEqual(c.expected.lines);
      const sale = await saleOf(data.saleId);
      expect({
        subtotal: Number(sale.subtotal_cents),
        discount: Number(sale.discount_cents),
        total: Number(sale.total_cents),
        vat: Number(sale.vat_cents),
      }).toEqual({
        subtotal: c.expected.subtotal,
        discount: c.expected.discount,
        total: c.expected.total,
        vat: c.expected.vat,
      });
    });
  });

  describe('cash rounding to 5 cents', () => {
    const totalOf = async (cents: number, payments: (due: number) => Payment[]) => {
      const v = await newVariant({ price: cents });
      return sell([{ variantId: v, quantity: 1 }], payments(cents));
    };

    it.each([
      [4995, 0, 4995],
      [4996, -1, 4995],
      [4997, -2, 4995],
      [4998, 2, 5000],
      [4999, 1, 5000],
      [5000, 0, 5000],
    ])('a cash total of %i is rounded by %i to %i', async (total, rounding, due) => {
      const { data, error } = await totalOf(total, () => [cash(10000)]);
      expect(error).toBeNull();
      expect(data).toMatchObject({
        totalCents: total,
        roundingCents: rounding,
        amountDueCents: due,
      });
      expect(data.changeCents).toBe(10000 - due);
    });

    it('can round a one or two cent sale down to nothing due', async () => {
      const v = await newVariant({ price: 2 });
      const free = await sell([{ variantId: v, quantity: 1 }], [cash(0)]);
      expect(free.error).toBeNull();
      expect(free.data).toMatchObject({
        totalCents: 2,
        roundingCents: -2,
        amountDueCents: 0,
        changeCents: 0,
      });

      const refused = await sell([{ variantId: v, quantity: 1 }], [cash(500)]);
      expect(refused.error?.code).toBe('RO004');
      expect(refused.error?.message).toContain('Nothing is due after rounding');
    });

    it('never rounds a card payment, or a split that includes a card', async () => {
      const onCard = await totalOf(4997, (due) => [card(due)]);
      expect(onCard.data).toMatchObject({ roundingCents: 0, amountDueCents: 4997 });

      const split = await totalOf(4997, () => [card(2000), cash(3000)]);
      expect(split.data).toMatchObject({
        roundingCents: 0,
        amountDueCents: 4997,
        changeCents: 3000 - 2997,
      });
    });

    it('keeps the books balanced: amount due always equals total plus rounding', async () => {
      for (const total of [101, 102, 103, 104, 1233, 99999]) {
        const { data } = await totalOf(total, () => [cash(200000)]);
        const sale = await saleOf(data.saleId);
        expect(sale.amount_due_cents).toBe(sale.total_cents + sale.rounding_cents);
        expect(Math.abs(sale.rounding_cents)).toBeLessThanOrEqual(2);
        expect(sale.amount_due_cents % 5).toBe(0);
      }
    });
  });

  describe('payments', () => {
    it('gives change from cash and records the payment', async () => {
      const v = await newVariant({ price: 3500 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [cash(5000)]);
      expect(data).toMatchObject({ amountDueCents: 3500, changeCents: 1500 });
      const payments = await service.from('sale_payments').select('*').eq('sale_id', data.saleId);
      expect(payments.data).toMatchObject([
        {
          method: 'cash',
          amount_cents: 3500,
          tendered_cents: 5000,
          change_cents: 1500,
          reference: null,
        },
      ]);
    });

    it('records a card payment only with the terminal reference', async () => {
      const v = await newVariant({ price: 2500 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(2500, ' AUTH-98765 ')]);
      const payments = await service.from('sale_payments').select('*').eq('sale_id', data.saleId);
      expect(payments.data).toMatchObject([
        { method: 'card', amount_cents: 2500, reference: 'AUTH-98765', tendered_cents: null },
      ]);
      expect((await sell([{ variantId: v, quantity: 1 }], [card(2500, '')])).error?.code).toBe(
        'RO004',
      );
      expect((await sell([{ variantId: v, quantity: 1 }], [card(2500, '   ')])).error?.code).toBe(
        'RO004',
      );
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [{ method: 'card', amountCents: 2500 }])).error
          ?.code,
      ).toBe('RO004');
    });

    it('splits a payment across card and cash', async () => {
      const v = await newVariant({ price: 6000 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(2500), cash(4000)]);
      expect(data).toMatchObject({ amountDueCents: 6000, changeCents: 500 });
      const payments = await service
        .from('sale_payments')
        .select('method, amount_cents')
        .eq('sale_id', data.saleId)
        .order('method');
      expect(payments.data).toEqual([
        { method: 'card', amount_cents: 2500 },
        { method: 'cash', amount_cents: 3500 },
      ]);
    });

    it('refuses payments that do not add up, and sells nothing', async () => {
      const v = await newVariant({ price: 5000 });
      await stock(v, 5);
      const refusals: Array<[string, Payment[]]> = [
        ['short cash', [cash(4000)]],
        ['no payment at all', []],
        ['short card', [card(4000)]],
        ['cards over the amount', [card(6000)]],
        ['cash when cards already cover it', [card(5000), cash(1000)]],
        ['two cash entries', [cash(3000), cash(3000)]],
        ['unknown method', [{ method: 'cheque', amountCents: 5000 }]],
        ['negative cash', [cash(-100)]],
        ['cash with a fraction of a cent', [cash(5000.5)]],
        ['cash as text', [{ method: 'cash', tenderedCents: '5000' }]],
        ['zero card', [card(0)]],
      ];
      for (const [label, payments] of refusals) {
        const { error } = await sell([{ variantId: v, quantity: 1 }], payments);
        expect(error?.code, label).toBe('RO004');
      }
      expect(await level(v)).toBe(5);
    });
  });

  describe('discounts', () => {
    it('is owner and manager only: a cashier is refused', async () => {
      const v = await newVariant({ price: 1000 });
      const asCashier = (extra: Record<string, unknown>) =>
        sell([{ variantId: v, quantity: 1, ...(extra.line as object) }], [card(900)], {
          actor: cara,
          discount: extra.sale,
        });
      expect(
        (await asCashier({ line: { discount: { type: 'percent', value: 10 } } })).error?.code,
      ).toBe('RO001');
      expect((await asCashier({ sale: { type: 'amount', value: 100 } })).error?.code).toBe('RO001');
      // A cashier can still sell without discounting.
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(1000)], { actor: cara })).error,
      ).toBeNull();
    });

    it('applies a percentage to one line, and works VAT out on the discounted price', async () => {
      const v = await newVariant({ price: 10000 });
      const { data, error } = await sell(
        [{ variantId: v, quantity: 1, discount: { type: 'percent', value: 10 } }],
        [card(9000)],
      );
      expect(error).toBeNull();
      const [line] = await itemsOf(data.saleId);
      // R100.00 less 10% = R90.00, with 15% VAT inside: 9000 x 15/115 = 1173.9 -> 1174.
      expect(line).toMatchObject({
        gross_cents: 10000,
        discount_cents: 1000,
        total_cents: 9000,
        vat_cents: 1174,
      });
      expect(await saleOf(data.saleId)).toMatchObject({
        subtotal_cents: 10000,
        discount_cents: 1000,
        total_cents: 9000,
      });
    });

    it('applies a fixed amount to one line', async () => {
      const v = await newVariant({ price: 2500 });
      const { data } = await sell(
        [{ variantId: v, quantity: 2, discount: { type: 'amount', value: 750 } }],
        [card(4250)],
      );
      const [line] = await itemsOf(data.saleId);
      expect(line).toMatchObject({ gross_cents: 5000, discount_cents: 750, total_cents: 4250 });
    });

    it('shares a whole-sale discount across the lines so the parts add up exactly', async () => {
      const a = await newVariant({ price: 100 });
      const b = await newVariant({ price: 100 });
      const c = await newVariant({ price: 100 });
      // R1.00 off R3.00 shared three ways: 33 + 33 + 33 leaves 1 cent for the first line.
      const { data, error } = await sell(
        [
          { variantId: a, quantity: 1 },
          { variantId: b, quantity: 1 },
          { variantId: c, quantity: 1 },
        ],
        [card(200)],
        { discount: { type: 'amount', value: 100, reason: 'Loyal customer' } },
      );
      expect(error).toBeNull();
      const lines = await itemsOf(data.saleId);
      expect(lines.map((l) => l.discount_cents)).toEqual([34, 33, 33]);
      expect(lines.reduce((sum, l) => sum + Number(l.discount_cents), 0)).toBe(100);
      const sale = await saleOf(data.saleId);
      expect(sale).toMatchObject({
        discount_cents: 100,
        total_cents: 200,
        discount_reason: 'Loyal customer',
      });
      expect(lines.reduce((sum, l) => sum + Number(l.vat_cents), 0)).toBe(sale.vat_cents);
    });

    it('shares a percentage discount in proportion to each line', async () => {
      const cheap = await newVariant({ price: 1000 });
      const dear = await newVariant({ price: 9000 });
      const { data } = await sell(
        [
          { variantId: cheap, quantity: 1 },
          { variantId: dear, quantity: 1 },
        ],
        [card(9000)],
        { discount: { type: 'percent', value: 10 } },
      );
      const lines = await itemsOf(data.saleId);
      expect(lines.map((l) => l.discount_cents)).toEqual([100, 900]);
      expect(data.totalCents).toBe(9000);
    });

    it('combines a line discount with a whole-sale discount', async () => {
      const a = await newVariant({ price: 2000 });
      const b = await newVariant({ price: 2000 });
      const { data } = await sell(
        [
          { variantId: a, quantity: 1, discount: { type: 'amount', value: 500 } },
          { variantId: b, quantity: 1 },
        ],
        [card(3000)],
        { discount: { type: 'amount', value: 500 } },
      );
      // After the line discount: 1500 + 2000 = 3500; the remaining 500 is shared 214 / 286.
      const lines = await itemsOf(data.saleId);
      expect(lines.map((l) => Number(l.discount_cents))).toEqual([500 + 214, 286]);
      expect(data.totalCents).toBe(3000);
    });

    it('allows a free item (100% off) and a sale that totals nothing', async () => {
      const v = await newVariant({ price: 1500 });
      const { data, error } = await sell(
        [{ variantId: v, quantity: 1, discount: { type: 'percent', value: 100 } }],
        [],
      );
      expect(error).toBeNull();
      expect(data).toMatchObject({ totalCents: 0, vatCents: 0, amountDueCents: 0 });
    });

    it('refuses discounts that are not valid', async () => {
      const v = await newVariant({ price: 1000 });
      const lineWith = (discount: unknown) =>
        sell([{ variantId: v, quantity: 1, discount } as Line], [card(1)]);
      for (const discount of [
        { type: 'percent', value: 0 },
        { type: 'percent', value: 101 },
        { type: 'percent', value: -5 },
        { type: 'percent', value: 10.005 },
        { type: 'amount', value: 0 },
        { type: 'amount', value: -50 },
        { type: 'amount', value: 10.5 },
        { type: 'amount', value: 1001 },
        { type: 'bogus', value: 10 },
        { type: 'percent', value: '10' },
        { type: 'percent' },
        'ten percent',
      ]) {
        expect((await lineWith(discount)).error?.code, JSON.stringify(discount)).toBe('RO004');
      }
      const saleLevel = (discount: unknown) =>
        sell([{ variantId: v, quantity: 1 }], [card(1)], { discount });
      expect((await saleLevel({ type: 'amount', value: 1001 })).error?.code).toBe('RO004');
      expect((await saleLevel({ type: 'percent', value: 150 })).error?.code).toBe('RO004');
      expect(
        (await saleLevel({ type: 'amount', value: 100, reason: 'x'.repeat(201) })).error?.code,
      ).toBe('RO004');
      expect((await saleLevel('lots')).error?.code).toBe('RO004');
    });
  });

  describe('stock', () => {
    it('takes sold quantities out of the branch and links each movement to the sale', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const { data } = await sell([{ variantId: v, quantity: 3 }], [card(3000)]);
      expect(await level(v)).toBe(7);
      const moves = await service
        .from('stock_movements')
        .select('reason, quantity_delta, source_type, source_id, branch_id')
        .eq('source_id', data.saleId);
      expect(moves.data).toEqual([
        {
          reason: 'sale',
          quantity_delta: -3,
          source_type: 'sale',
          source_id: data.saleId,
          branch_id: mainA,
        },
      ]);
    });

    it('sells a decimal quantity of a weighed item', async () => {
      const v = await newVariant({ unit: 'kg', price: 10000 });
      await stock(v, 5);
      await sell([{ variantId: v, quantity: 1.25 }], [card(12500)]);
      expect(await level(v)).toBe(3.75);
    });

    it('does not touch stock for items that are not tracked', async () => {
      const service_ = await newVariant({ trackStock: false, price: 5000 });
      const { data } = await sell([{ variantId: service_, quantity: 1 }], [card(5000)]);
      const moves = await service.from('stock_movements').select('id').eq('source_id', data.saleId);
      expect(moves.data).toEqual([]);
      const [line] = await itemsOf(data.saleId);
      expect(line?.tracks_stock).toBe(false);
    });

    it('lets a sale go through when the count is too low, and says so', async () => {
      const v = await newVariant({ price: 1000 });
      await stock(v, 2);
      const { data, error } = await sell([{ variantId: v, quantity: 5 }], [card(5000)]);
      expect(error).toBeNull();
      expect(data.negativeStock).toHaveLength(1);
      expect(data.negativeStock[0]).toMatchObject({ variantId: v, quantityAfter: -3 });
      expect(await level(v)).toBe(-3);
    });

    it('lets a sale go through for an item that has no stock record at all', async () => {
      const v = await newVariant({ price: 1000 });
      const { data, error } = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      expect(error).toBeNull();
      expect(data.negativeStock[0]).toMatchObject({ quantityAfter: -1 });
    });

    it('keeps the level equal to the ledger when many sales happen at once', async () => {
      const v = await newVariant({ price: 100 });
      await stock(v, 3);
      const results = await Promise.all(
        Array.from({ length: 10 }, () => sell([{ variantId: v, quantity: 1 }], [card(100)])),
      );
      expect(results.every((r) => !r.error)).toBe(true);
      expect(await level(v)).toBe(-7);
      const ledger = await service
        .from('stock_movements')
        .select('quantity_delta')
        .eq('variant_id', v)
        .eq('branch_id', mainA);
      const sum = (ledger.data as Array<{ quantity_delta: string }>).reduce(
        (t, r) => t + Number(r.quantity_delta),
        0,
      );
      expect(sum).toBe(-7);
    });

    it('leaves manual adjustments and transfers unable to go negative', async () => {
      const v = await newVariant();
      await stock(v, 1);
      const remove = await rpc('record_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_branch_id: mainA,
        p_variant_id: v,
        p_delta: -5,
        p_reason: 'damaged',
        p_note: null,
      });
      expect(remove.error?.code).toBe('RO003');
      // Selling it afterwards is still fine.
      expect((await sell([{ variantId: v, quantity: 5 }], [card(5000)])).error).toBeNull();
    });

    it('takes stock only from the branch that made the sale', async () => {
      const v = await newVariant();
      await stock(v, 10, mainA);
      await stock(v, 10, shopA);
      await sell([{ variantId: v, quantity: 4 }], [card(4000)], { branch: shopA });
      expect(await level(v, mainA)).toBe(10);
      expect(await level(v, shopA)).toBe(6);
    });
  });

  describe('invoice numbers', () => {
    it('are sequential and gap-free per business, even when sales happen at the same moment', async () => {
      const v = await newVariant({ price: 100 });
      const before =
        (
          (
            await service
              .from('sales')
              .select('invoice_seq')
              .eq('business_id', businessA)
              .order('invoice_seq', { ascending: false })
              .limit(1)
          ).data as Array<{ invoice_seq: number }>
        )[0]?.invoice_seq ?? 0;

      const results = await Promise.all(
        Array.from({ length: 15 }, () => sell([{ variantId: v, quantity: 1 }], [card(100)])),
      );
      expect(results.every((r) => !r.error)).toBe(true);
      const sequences = results
        .map((r) => r.data.invoiceNumber as string)
        .map((n) => Number(n.split('-')[1]))
        .sort((a, b) => a - b);
      expect(sequences).toEqual(Array.from({ length: 15 }, (_, i) => before + i + 1));
    });

    it('use no number when a sale fails', async () => {
      const v = await newVariant({ price: 1000 });
      const first = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      expect((await sell([{ variantId: v, quantity: 1 }], [cash(10)])).error?.code).toBe('RO004'); // short
      expect((await sell([], [])).error?.code).toBe('RO004');
      const next = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const seq = (r: { data: { invoiceNumber: string } }) =>
        Number(r.data.invoiceNumber.split('-')[1]);
      expect(seq(next)).toBe(seq(first) + 1);
    });

    it('format as a prefix and a six digit number, and each business has its own series', async () => {
      const v = await newVariant({ price: 100, business: businessB, actor: bob });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(100)], {
        actor: bob,
        business: businessB,
        branch: mainB,
      });
      expect(data.invoiceNumber).toBe('INV-000001');
      const second = await sell([{ variantId: v, quantity: 1 }], [card(100)], {
        actor: bob,
        business: businessB,
        branch: mainB,
      });
      expect(second.data.invoiceNumber).toBe('INV-000002');
    });

    it('cannot be duplicated, even by the backend', async () => {
      const v = await newVariant({ price: 100 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(100)]);
      const sale = await saleOf(data.saleId);
      const dupe = await service.from('sales').insert({
        business_id: businessA,
        branch_id: mainA,
        invoice_number: sale.invoice_number,
        invoice_seq: sale.invoice_seq + 100000,
        cashier_user_id: alice.id,
        item_count: 1,
        subtotal_cents: 100,
        total_cents: 100,
        vat_cents: 13,
        amount_due_cents: 100,
        idempotency_key: key(),
      });
      expect(dupe.error).not.toBeNull();
    });
  });

  describe('sending the same sale twice', () => {
    it('returns the first sale and charges nothing more', async () => {
      const v = await newVariant({ price: 2000 });
      await stock(v, 10);
      const reference = key();
      const first = await sell([{ variantId: v, quantity: 2 }], [card(4000)], { key: reference });
      const again = await sell([{ variantId: v, quantity: 2 }], [card(4000)], { key: reference });
      expect(first.data.replayed).toBe(false);
      expect(again.error).toBeNull();
      expect(again.data).toMatchObject({
        replayed: true,
        saleId: first.data.saleId,
        invoiceNumber: first.data.invoiceNumber,
        totalCents: first.data.totalCents,
      });
      expect(await level(v)).toBe(8);
      const count = await service
        .from('sales')
        .select('id', { count: 'exact', head: true })
        .eq('idempotency_key', reference);
      expect(count.count).toBe(1);
    });

    it('creates exactly one sale when the same reference arrives many times at once', async () => {
      const v = await newVariant({ price: 500 });
      await stock(v, 20);
      const reference = key();
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          sell([{ variantId: v, quantity: 1 }], [card(500)], { key: reference }),
        ),
      );
      expect(results.every((r) => !r.error)).toBe(true);
      expect(new Set(results.map((r) => r.data.saleId)).size).toBe(1);
      expect(results.filter((r) => !r.data.replayed)).toHaveLength(1);
      expect(await level(v)).toBe(19);
    });

    it('refuses a reference already used by someone else, and malformed references', async () => {
      const v = await newVariant({ price: 500 });
      const reference = key();
      await sell([{ variantId: v, quantity: 1 }], [card(500)], { key: reference });
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(500)], { key: reference, actor: cara }))
          .error?.code,
      ).toBe('RO003');
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(500)], { key: 'short' })).error?.code,
      ).toBe('RO004');
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(500)], { key: 'has spaces in it!!' }))
          .error?.code,
      ).toBe('RO004');
    });
  });

  describe('validating the request', () => {
    it('refuses empty, oversized and malformed sales', async () => {
      const v = await newVariant({ price: 100 });
      const pay = [card(100)];
      expect((await sell([], pay)).error?.code).toBe('RO004');
      const many = Array.from({ length: 101 }, () => ({ variantId: v, quantity: 1 }));
      expect((await sell(many, pay)).error?.code).toBe('RO004');
      expect(
        (
          await sell(
            [
              { variantId: v, quantity: 1 },
              { variantId: v, quantity: 2 },
            ],
            pay,
          )
        ).error?.code,
      ).toBe('RO004');
      for (const quantity of [0, -1, 1.0005, 1000000, 'two' as unknown as number]) {
        expect((await sell([{ variantId: v, quantity }], pay)).error?.code, String(quantity)).toBe(
          'RO004',
        );
      }
      expect((await sell([{ variantId: 'not-a-uuid', quantity: 1 }], pay)).error?.code).toBe(
        'RO004',
      );
      expect((await sell({ variantId: v } as unknown as Line[], pay)).error?.code).toBe('RO004');
      expect(
        (await sell([{ variantId: v, quantity: 1 }], 'cash' as unknown as Payment[])).error?.code,
      ).toBe('RO004');
      expect(
        (await sell([{ variantId: v, quantity: 1 }], pay, { note: 'x'.repeat(501) })).error?.code,
      ).toBe('RO004');
    });

    it('refuses unknown items, items from another business and items no longer for sale', async () => {
      const mine = await newVariant({ price: 100 });
      const theirs = await newVariant({ price: 100, business: businessB, actor: bob });
      const pay = [card(100)];
      expect(
        (await sell([{ variantId: '00000000-0000-0000-0000-000000000000', quantity: 1 }], pay))
          .error?.code,
      ).toBe('RO002');
      expect((await sell([{ variantId: theirs, quantity: 1 }], pay)).error?.code).toBe('RO002');

      await service.from('product_variants').update({ is_active: false }).eq('id', mine);
      const inactive = await sell([{ variantId: mine, quantity: 1 }], pay);
      expect(inactive.error?.code).toBe('RO003');
      expect(inactive.error?.message).toContain('no longer for sale');

      const archived = await newVariant({ price: 100 });
      const productId = (
        (await service.from('product_variants').select('product_id').eq('id', archived).single())
          .data as {
          product_id: string;
        }
      ).product_id;
      await service.from('products').update({ is_active: false }).eq('id', productId);
      expect((await sell([{ variantId: archived, quantity: 1 }], pay)).error?.code).toBe('RO003');
    });

    it('sells nothing at all when any line is refused', async () => {
      const good = await newVariant({ price: 100 });
      await stock(good, 5);
      const before = await service
        .from('sales')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', businessA);
      const { error } = await sell(
        [
          { variantId: good, quantity: 1 },
          { variantId: '00000000-0000-0000-0000-000000000000', quantity: 1 },
        ],
        [card(200)],
      );
      expect(error?.code).toBe('RO002');
      expect(await level(good)).toBe(5);
      const after = await service
        .from('sales')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', businessA);
      expect(after.count).toBe(before.count);
    });
  });

  describe('who may sell, and where', () => {
    it('lets a cashier sell, and refuses outsiders and people from another business', async () => {
      const v = await newVariant({ price: 100 });
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(100)], { actor: cara })).error,
      ).toBeNull();
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(100)], { actor: bob })).error?.code,
      ).toBe('RO001');
    });

    it('respects branch access and inactive branches', async () => {
      const v = await newVariant({ price: 100 });
      // Dan works in the second branch only.
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(100)], { actor: dan, branch: mainA }))
          .error?.code,
      ).toBe('RO001');
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(100)], { actor: dan, branch: shopA }))
          .error,
      ).toBeNull();
      expect(
        (await sell([{ variantId: v, quantity: 1 }], [card(100)], { branch: mainB })).error?.code,
      ).toBe('RO002');

      await service.from('branches').update({ is_active: false }).eq('id', shopA);
      const inactive = await sell([{ variantId: v, quantity: 1 }], [card(100)], {
        actor: dan,
        branch: shopA,
      });
      await service.from('branches').update({ is_active: true }).eq('id', shopA);
      expect(inactive.error?.code).toBe('RO003');
    });
  });

  describe('completed sales never change', () => {
    it('cannot be edited or deleted, even by the backend', async () => {
      const v = await newVariant({ price: 1000 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const [line] = await itemsOf(data.saleId);

      for (const [table, id, patch] of [
        ['sales', data.saleId, { total_cents: 1 }],
        ['sale_items', line?.id, { total_cents: 1 }],
        [
          'sale_payments',
          (await service.from('sale_payments').select('id').eq('sale_id', data.saleId).single())
            .data?.id,
          { amount_cents: 1 },
        ],
      ] as Array<[string, string, Record<string, unknown>]>) {
        const update = await service.from(table).update(patch).eq('id', id);
        expect(update.error, `update ${table}`).not.toBeNull();
        const del = await service.from(table).delete().eq('id', id);
        expect(del.error, `delete ${table}`).not.toBeNull();
      }
      const cost = await service
        .from('sale_item_costs')
        .update({ unit_cost_cents: 0 })
        .eq('sale_item_id', line?.id);
      expect(cost.error).not.toBeNull();
      expect(await saleOf(data.saleId)).toMatchObject({ total_cents: 1000, status: 'completed' });
    });

    it('cannot be written or created from a browser', async () => {
      const v = await newVariant({ price: 1000 });
      const insert = await aliceDb.from('sales').insert({
        business_id: businessA,
        branch_id: mainA,
        invoice_number: 'HACK-1',
        invoice_seq: 888888,
        cashier_user_id: alice.id,
        item_count: 1,
        subtotal_cents: 1,
        total_cents: 1,
        vat_cents: 0,
        amount_due_cents: 1,
        idempotency_key: key(),
      });
      expect(insert.error).not.toBeNull();

      const call = await aliceDb.rpc('create_sale', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_branch_id: mainA,
        p_key: key(),
        p_items: [{ variantId: v, quantity: 1 }],
        p_discount: null,
        p_payments: [card(1000)],
        p_note: null,
      });
      expect(call.error).not.toBeNull();
    });
  });

  describe('who can read sales (RLS)', () => {
    it('shows sales to people who can use the branch, never across businesses', async () => {
      const v = await newVariant({ price: 1000 });
      const { data } = await sell([{ variantId: v, quantity: 1 }], [card(1000)]);
      const read = (db: SupabaseClient, table: string, column = 'id') =>
        db.from(table).select('*').eq(column, data.saleId);

      expect((await read(caraDb, 'sales')).data).toHaveLength(1);
      expect((await read(caraDb, 'sale_items', 'sale_id')).data).toHaveLength(1);
      expect((await read(caraDb, 'sale_payments', 'sale_id')).data).toHaveLength(1);
      expect((await read(bobDb, 'sales')).data).toEqual([]);
      expect((await read(bobDb, 'sale_items', 'sale_id')).data).toEqual([]);
      expect((await read(bobDb, 'sale_payments', 'sale_id')).data).toEqual([]);
    });

    it('limits a branch-restricted person to the sales of their own branch', async () => {
      const v = await newVariant({ price: 100 });
      const inMain = await sell([{ variantId: v, quantity: 1 }], [card(100)], { branch: mainA });
      const inShop = await sell([{ variantId: v, quantity: 1 }], [card(100)], { branch: shopA });
      const seen = await danDb
        .from('sales')
        .select('id')
        .in('id', [inMain.data.saleId, inShop.data.saleId]);
      expect(seen.data).toEqual([{ id: inShop.data.saleId }]);
    });

    it('keeps the invoice number series out of reach of browsers', async () => {
      const own = await aliceDb.from('invoice_series').select('*');
      expect(own.data ?? []).toEqual([]);
      const write = await aliceDb
        .from('invoice_series')
        .update({ next_number: 1 })
        .eq('business_id', businessA);
      expect(write.error ?? write.data).toBeTruthy();
      const next = (
        await service
          .from('invoice_series')
          .select('next_number')
          .eq('business_id', businessA)
          .single()
      ).data as {
        next_number: number;
      };
      expect(next.next_number).toBeGreaterThan(1);
    });
  });

  describe('permissions for new businesses', () => {
    it('gives owners and managers the right sales permissions, cashiers sell and view only', async () => {
      const { data } = await service
        .from('role_permissions')
        .select('permission_key, roles!inner(key, business_id)')
        .eq('roles.business_id', businessA)
        .like('permission_key', 'sales.%');
      const rows = data as unknown as Array<{ permission_key: string; roles: { key: string } }>;
      const byRole = (role: string) =>
        rows
          .filter((r) => r.roles.key === role)
          .map((r) => r.permission_key)
          .sort();
      expect(byRole('owner')).toEqual([
        'sales.create',
        'sales.discount',
        'sales.refund',
        'sales.view',
      ]);
      expect(byRole('manager')).toEqual([
        'sales.create',
        'sales.discount',
        'sales.refund',
        'sales.view',
      ]);
      expect(byRole('cashier')).toEqual(['sales.create', 'sales.view']);
    });
  });
});
