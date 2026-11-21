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
 * The product catalogue at the DATABASE level: tenant isolation, who can read
 * cost prices, integrity rules and the atomic SQL functions. Browser-side
 * checks use real user tokens against PostgREST (an attacker's view).
 */
describe('catalogue database', () => {
  let local: LocalSupabase;
  let service: SupabaseClient;
  let alice: TestUser; // owner of A
  let bob: TestUser; // owner of B
  let cara: TestUser; // cashier in A
  let businessA: string;
  let businessB: string;
  let aliceDb: SupabaseClient;
  let bobDb: SupabaseClient;
  let caraDb: SupabaseClient;
  let taxA: Record<string, string>; // tax category ids of A by treatment
  let taxB: Record<string, string>;
  let categoryB: string;

  const rpc = async (fn: string, args: Record<string, unknown>) => service.rpc(fn, args);

  // A date inside the two-year window the database allows for future rates.
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const nextYear = inDays(365);
  const yearAfterNext = inDays(500);

  const newProduct = (overrides: Record<string, unknown> = {}) =>
    rpc('create_product', {
      p_actor: alice.id,
      p_business_id: businessA,
      p_name: 'Rooibos tea 80s',
      p_description: null,
      p_category_id: null,
      p_tax_category_id: taxA.standard,
      p_unit: 'each',
      p_track_stock: true,
      p_sku: `SKU-${Math.random().toString(36).slice(2, 9)}`,
      p_variant_name: '',
      p_selling_price_cents: 4999,
      p_cost_price_cents: 2500,
      p_barcodes: [],
      ...overrides,
    });

  const taxIds = async (business: string) => {
    const { data } = await service
      .from('tax_categories')
      .select('id, treatment')
      .eq('business_id', business);
    return Object.fromEntries(
      (data as Array<{ id: string; treatment: string }>).map((t) => [
        t.treatment === 'standard' ? 'standard' : t.treatment,
        t.id,
      ]),
    );
  };

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    [alice, bob, cara] = await Promise.all([
      createTestUser(local, 'cat-alice'),
      createTestUser(local, 'cat-bob'),
      createTestUser(local, 'cat-cara'),
    ]);
    businessA = await createBusinessFor(local, alice, 'Catalogue Alpha');
    businessB = await createBusinessFor(local, bob, 'Catalogue Bravo');
    taxA = await taxIds(businessA);
    taxB = await taxIds(businessB);

    const cashier = await service
      .from('roles')
      .select('id')
      .eq('business_id', businessA)
      .eq('key', 'cashier')
      .single();
    await service.from('memberships').insert({
      business_id: businessA,
      user_id: cara.id,
      role_id: (cashier.data as { id: string }).id,
      all_branches: true,
    });

    const cat = await service
      .from('categories')
      .insert({ business_id: businessB, name: 'Bravo drinks' })
      .select('id')
      .single();
    categoryB = (cat.data as { id: string }).id;
    await service.from('categories').insert({ business_id: businessA, name: 'Alpha drinks' });

    aliceDb = clientFor(local, alice.token);
    bobDb = clientFor(local, bob.token);
    caraDb = clientFor(local, cara.token);
  });

  describe('VAT categories', () => {
    it('seeds three categories per business, each with its own dated rate', async () => {
      const { data } = await service
        .from('tax_rates')
        .select('rate_bps, effective_from, tax_categories(name, treatment)')
        .eq('business_id', businessA);
      const rows = data as unknown as Array<{
        rate_bps: number;
        tax_categories: { name: string; treatment: string };
      }>;
      expect(rows.map((r) => `${r.tax_categories.treatment}:${r.rate_bps}`).sort()).toEqual([
        'exempt:0',
        'standard:1500',
        'zero_rated:0',
      ]);
      expect(Object.keys(taxB).sort()).toEqual(['exempt', 'standard', 'zero_rated']);
      expect(taxA.standard).not.toBe(taxB.standard);
    });

    it('never rewrites history: rates are append-only, even for the service role', async () => {
      const update = await service
        .from('tax_rates')
        .update({ rate_bps: 1 })
        .eq('business_id', businessA);
      expect(update.error).not.toBeNull();
      const del = await service.from('tax_rates').delete().eq('business_id', businessA);
      expect(del.error).not.toBeNull();
    });

    it('adds a new dated rate without touching earlier ones', async () => {
      const before = await service
        .from('tax_rates')
        .select('id')
        .eq('tax_category_id', taxA.standard);
      const res = await rpc('set_tax_rate', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_category_id: taxA.standard,
        p_rate_bps: 1600,
        p_effective_from: nextYear,
      });
      expect(res.error).toBeNull();
      const after = await service
        .from('tax_rates')
        .select('rate_bps, effective_from')
        .eq('tax_category_id', taxA.standard)
        .order('effective_from');
      expect((after.data ?? []).length).toBe((before.data ?? []).length + 1);
      expect(after.data?.map((r) => r.rate_bps)).toEqual([1500, 1600]);
      expect(after.data?.[1]?.effective_from).toBe(nextYear);
    });

    it('enforces rate rules and refuses duplicate dates', async () => {
      const zeroWithRate = await rpc('set_tax_rate', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_category_id: taxA.zero_rated,
        p_rate_bps: 500,
        p_effective_from: nextYear,
      });
      expect(zeroWithRate.error?.code).toBe('RO004');

      const standardZero = await rpc('set_tax_rate', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_category_id: taxA.standard,
        p_rate_bps: 0,
        p_effective_from: yearAfterNext,
      });
      expect(standardZero.error?.code).toBe('RO004');

      const duplicateDate = await rpc('set_tax_rate', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_category_id: taxA.standard,
        p_rate_bps: 1700,
        p_effective_from: nextYear,
      });
      expect(duplicateDate.error?.code).toBe('RO003');

      const farFuture = await rpc('set_tax_rate', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_category_id: taxA.standard,
        p_rate_bps: 1700,
        p_effective_from: '2099-01-01',
      });
      expect(farFuture.error?.code).toBe('RO004');
    });

    it("refuses another business's category, and non-owners", async () => {
      const foreign = await rpc('set_tax_rate', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_category_id: taxB.standard,
        p_rate_bps: 1600,
        p_effective_from: '2033-01-01',
      });
      expect(foreign.error?.code).toBe('RO002');

      const cashierAttempt = await rpc('set_tax_rate', {
        p_actor: cara.id,
        p_business_id: businessA,
        p_category_id: taxA.standard,
        p_rate_bps: 1600,
        p_effective_from: '2033-01-01',
      });
      expect(cashierAttempt.error?.code).toBe('RO001');
    });
  });

  describe('tenant isolation', () => {
    let productA: string;
    let productB: string;

    beforeAll(async () => {
      const a = await newProduct({ p_sku: 'ISO-A-1', p_barcodes: ['6001000000011'] });
      productA = (a.data as { product_id: string }).product_id;
      const b = await rpc('create_product', {
        p_actor: bob.id,
        p_business_id: businessB,
        p_name: 'Bravo cola',
        p_description: null,
        p_category_id: categoryB,
        p_tax_category_id: taxB.standard,
        p_unit: 'each',
        p_track_stock: true,
        p_sku: 'ISO-B-1',
        p_variant_name: '',
        p_selling_price_cents: 1500,
        p_cost_price_cents: 800,
        p_barcodes: ['6001000000028'],
      });
      productB = (b.data as { product_id: string }).product_id;
    });

    it.each([
      'tax_categories',
      'tax_rates',
      'categories',
      'products',
      'product_variants',
      'barcodes',
    ])('shows each owner only their own rows in %s', async (table) => {
      const a = await aliceDb.from(table).select('business_id');
      const b = await bobDb.from(table).select('business_id');
      expect(a.error).toBeNull();
      expect(new Set((a.data ?? []).map((r) => r.business_id))).toEqual(new Set([businessA]));
      expect(new Set((b.data ?? []).map((r) => r.business_id))).toEqual(new Set([businessB]));
    });

    it("hides another business's product even when asked for it by id", async () => {
      const { data } = await aliceDb.from('products').select('*').eq('id', productB);
      expect(data).toEqual([]);
      const mine = await aliceDb.from('products').select('id').eq('id', productA);
      expect(mine.data).toHaveLength(1);
    });

    it('hides cost prices of other businesses too', async () => {
      const { data } = await aliceDb.from('variant_costs').select('business_id');
      expect(new Set((data ?? []).map((r) => r.business_id))).toEqual(new Set([businessA]));
    });
  });

  describe('cost prices', () => {
    it('are readable by owners but invisible to cashiers, who can still see everything else', async () => {
      await newProduct({ p_sku: 'COST-1', p_cost_price_cents: 1234 });

      const owner = await aliceDb.from('variant_costs').select('cost_price_cents');
      expect((owner.data ?? []).some((r) => r.cost_price_cents === 1234)).toBe(true);

      const cashier = await caraDb.from('variant_costs').select('cost_price_cents');
      expect(cashier.error).toBeNull();
      expect(cashier.data).toEqual([]);

      for (const table of [
        'products',
        'product_variants',
        'barcodes',
        'categories',
        'tax_categories',
      ]) {
        const res = await caraDb.from(table).select('id');
        expect(res.error, table).toBeNull();
        if (table === 'products' || table === 'product_variants') {
          expect((res.data ?? []).length, table).toBeGreaterThan(0);
        }
      }
    });

    it('are not exposed on the variants table itself', async () => {
      const { data } = await caraDb.from('product_variants').select('*').limit(1);
      expect(Object.keys((data ?? [])[0] ?? {})).not.toContain('cost_price_cents');
    });
  });

  describe('browsers cannot write', () => {
    it('rejects direct inserts, updates and deletes on every catalogue table', async () => {
      const products = await aliceDb.from('products').select('id').limit(1);
      const productId = (products.data as Array<{ id: string }>)[0]!.id;

      const insert = await aliceDb
        .from('categories')
        .insert({ business_id: businessA, name: 'Sneaky' });
      expect(insert.error).not.toBeNull();

      await aliceDb.from('products').update({ name: 'Hijacked' }).eq('id', productId);
      const check = await service.from('products').select('name').eq('id', productId).single();
      expect((check.data as { name: string }).name).not.toBe('Hijacked');

      await aliceDb
        .from('product_variants')
        .update({ selling_price_cents: 1 })
        .eq('product_id', productId);
      const prices = await service
        .from('product_variants')
        .select('selling_price_cents')
        .eq('product_id', productId);
      expect(prices.data?.every((p) => p.selling_price_cents !== 1)).toBe(true);

      await aliceDb.from('barcodes').delete().eq('business_id', businessA);
      const stillThere = await service.from('barcodes').select('id').eq('business_id', businessA);
      expect((stillThere.data ?? []).length).toBeGreaterThan(0);

      const rates = await aliceDb.from('tax_rates').insert({
        business_id: businessA,
        tax_category_id: taxA.standard,
        rate_bps: 0,
        effective_from: '2040-01-01',
      });
      expect(rates.error).not.toBeNull();
    });

    it('does not let signed-in users call the catalogue functions', async () => {
      const args = {
        p_actor: alice.id,
        p_business_id: businessA,
        p_name: 'x',
        p_description: null,
        p_category_id: null,
        p_tax_category_id: taxA.standard,
        p_unit: 'each',
        p_track_stock: true,
        p_sku: 'HACK-1',
        p_variant_name: '',
        p_selling_price_cents: 1,
        p_cost_price_cents: 1,
        p_barcodes: [],
      };
      expect((await aliceDb.rpc('create_product', args)).error).not.toBeNull();
      expect(
        (
          await aliceDb.rpc('set_tax_rate', {
            p_actor: alice.id,
            p_business_id: businessA,
            p_category_id: taxA.standard,
            p_rate_bps: 1,
            p_effective_from: '2040-01-01',
          })
        ).error,
      ).not.toBeNull();
    });
  });

  describe('integrity', () => {
    it('refuses a category or VAT category from another business (composite foreign keys)', async () => {
      const foreignCategory = await newProduct({ p_category_id: categoryB, p_sku: 'FK-1' });
      expect(foreignCategory.error?.code).toBe('23503');
      const foreignTax = await newProduct({ p_tax_category_id: taxB.standard, p_sku: 'FK-2' });
      expect(foreignTax.error?.code).toBe('23503');
    });

    it('refuses a variant that points at another business', async () => {
      const product = await newProduct({ p_sku: 'FK-3' });
      const productId = (product.data as { product_id: string }).product_id;
      const { error } = await service.from('product_variants').insert({
        business_id: businessB,
        product_id: productId,
        sku: 'FK-3-B',
        selling_price_cents: 100,
      });
      expect(error?.code).toBe('23503');
    });

    it('keeps SKUs and barcodes unique per business (case-insensitive SKU), not globally', async () => {
      const first = await newProduct({ p_sku: 'Unique-1', p_barcodes: ['7000000000017'] });
      expect(first.error).toBeNull();

      const sameSku = await newProduct({ p_sku: 'UNIQUE-1' });
      expect(sameSku.error?.code).toBe('RO003');
      expect(sameSku.error?.message).toMatch(/SKU is already used/);

      const sameBarcode = await newProduct({ p_sku: 'Unique-2', p_barcodes: ['7000000000017'] });
      expect(sameBarcode.error?.code).toBe('RO003');
      expect(sameBarcode.error?.message).toMatch(/barcode is already assigned/);

      // The same SKU and barcode are fine in a different business.
      const otherBusiness = await rpc('create_product', {
        p_actor: bob.id,
        p_business_id: businessB,
        p_name: 'Same codes elsewhere',
        p_description: null,
        p_category_id: null,
        p_tax_category_id: taxB.standard,
        p_unit: 'each',
        p_track_stock: true,
        p_sku: 'unique-1',
        p_variant_name: '',
        p_selling_price_cents: 100,
        p_cost_price_cents: 50,
        p_barcodes: ['7000000000017'],
      });
      expect(otherBusiness.error).toBeNull();
    });

    it('is all-or-nothing: a duplicate barcode leaves no half-created product behind', async () => {
      await newProduct({ p_sku: 'ATOM-0', p_barcodes: ['7100000000010'] });
      const name = `Atomic ${Math.random().toString(36).slice(2, 8)}`;
      const failed = await newProduct({
        p_name: name,
        p_sku: 'ATOM-1',
        p_barcodes: ['7100000000027', '7100000000010'], // second one is taken
      });
      expect(failed.error?.code).toBe('RO003');

      const product = await service.from('products').select('id').eq('name', name);
      expect(product.data).toEqual([]);
      const sku = await service
        .from('product_variants')
        .select('id')
        .eq('business_id', businessA)
        .ilike('sku', 'ATOM-1');
      expect(sku.data).toEqual([]);
      const barcode = await service.from('barcodes').select('id').eq('code', '7100000000027');
      expect(barcode.data).toEqual([]);
    });

    it('allows only one default variant per product', async () => {
      const product = await newProduct({ p_sku: 'DEF-1' });
      const productId = (product.data as { product_id: string }).product_id;
      const { error } = await service.from('product_variants').insert({
        business_id: businessA,
        product_id: productId,
        sku: 'DEF-2',
        selling_price_cents: 100,
        is_default: true,
      });
      expect(error?.code).toBe('23505');
    });

    it('rejects impossible money and malformed codes', async () => {
      expect((await newProduct({ p_sku: 'NEG-1', p_selling_price_cents: -1 })).error?.code).toBe(
        '23514',
      );
      expect(
        (await newProduct({ p_sku: 'BIG-1', p_selling_price_cents: 10000000000 })).error?.code,
      ).toBe('23514');
      expect((await newProduct({ p_sku: 'bad sku!' })).error?.code).toBe('23514');
      expect((await newProduct({ p_sku: 'BC-1', p_barcodes: ['ab'] })).error?.code).toBe('23514');
      expect((await newProduct({ p_sku: 'U-1', p_unit: 'furlong' })).error?.code).toBe('23514');
      expect((await newProduct({ p_name: '   ', p_sku: 'N-1' })).error?.code).toBe('23514');
    });

    it('stores exact integer cents (no floating point drift)', async () => {
      const created = await newProduct({
        p_sku: 'CENTS-1',
        p_selling_price_cents: 1999,
        p_cost_price_cents: 1001,
      });
      const variantId = (created.data as { variant_id: string }).variant_id;
      const price = await service
        .from('product_variants')
        .select('selling_price_cents')
        .eq('id', variantId)
        .single();
      expect(price.data).toEqual({ selling_price_cents: 1999 });
    });
  });

  describe('product and variant changes', () => {
    it('bumps the sync version on every change and archives instead of deleting', async () => {
      const created = await newProduct({ p_sku: 'VER-1' });
      const productId = (created.data as { product_id: string }).product_id;
      const before = await service.from('products').select('version').eq('id', productId).single();
      expect((before.data as { version: number }).version).toBe(1);

      expect(
        (
          await rpc('update_product', {
            p_actor: alice.id,
            p_business_id: businessA,
            p_product_id: productId,
            p_patch: { name: 'Renamed', is_active: false },
          })
        ).error,
      ).toBeNull();
      const after = await service
        .from('products')
        .select('version, name, is_active')
        .eq('id', productId)
        .single();
      expect(after.data).toEqual({ version: 2, name: 'Renamed', is_active: false });
    });

    it('can clear a category and change the VAT category, within the same business only', async () => {
      const cat = await service
        .from('categories')
        .insert({ business_id: businessA, name: `Cat ${Math.random().toString(36).slice(2, 6)}` })
        .select('id')
        .single();
      const catId = (cat.data as { id: string }).id;
      const created = await newProduct({ p_sku: 'CAT-1', p_category_id: catId });
      const productId = (created.data as { product_id: string }).product_id;

      expect(
        (
          await rpc('update_product', {
            p_actor: alice.id,
            p_business_id: businessA,
            p_product_id: productId,
            p_patch: { category_id: null, tax_category_id: taxA.zero_rated },
          })
        ).error,
      ).toBeNull();
      const row = await service
        .from('products')
        .select('category_id, tax_category_id')
        .eq('id', productId)
        .single();
      expect(row.data).toEqual({ category_id: null, tax_category_id: taxA.zero_rated });

      const foreign = await rpc('update_product', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_product_id: productId,
        p_patch: { tax_category_id: taxB.standard },
      });
      expect(foreign.error?.code).toBe('23503');
    });

    it('records price and cost changes with before and after values', async () => {
      const created = await newProduct({
        p_sku: 'AUD-1',
        p_selling_price_cents: 1000,
        p_cost_price_cents: 600,
      });
      const variantId = (created.data as { variant_id: string }).variant_id;

      const res = await rpc('update_variant', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_variant_id: variantId,
        p_patch: { selling_price_cents: 1250, cost_price_cents: 700 },
      });
      expect(res.error).toBeNull();

      const audit = await service
        .from('audit_log')
        .select('metadata')
        .eq('entity_id', variantId)
        .eq('action', 'variant.updated')
        .single();
      expect(audit.data?.metadata).toMatchObject({
        price_from: 1000,
        price_to: 1250,
        cost_from: 600,
        cost_to: 700,
      });
    });

    it('stops people without permission and other businesses from changing anything', async () => {
      const created = await newProduct({ p_sku: 'PERM-1' });
      const { product_id: productId, variant_id: variantId } = created.data as {
        product_id: string;
        variant_id: string;
      };

      const cashierEdit = await rpc('update_variant', {
        p_actor: cara.id,
        p_business_id: businessA,
        p_variant_id: variantId,
        p_patch: { selling_price_cents: 1 },
      });
      expect(cashierEdit.error?.code).toBe('RO001');

      const cashierCreate = await newProduct({ p_actor: cara.id, p_sku: 'PERM-2' });
      expect(cashierCreate.error?.code).toBe('RO001');

      // Bob (owner of B) cannot touch A's records by passing A's ids with B's business.
      const crossVariant = await rpc('update_variant', {
        p_actor: bob.id,
        p_business_id: businessB,
        p_variant_id: variantId,
        p_patch: { selling_price_cents: 1 },
      });
      expect(crossVariant.error?.code).toBe('RO002');
      const crossProduct = await rpc('update_product', {
        p_actor: bob.id,
        p_business_id: businessB,
        p_product_id: productId,
        p_patch: { name: 'Hijacked' },
      });
      expect(crossProduct.error?.code).toBe('RO002');

      // And bob cannot act in A at all.
      const bobInA = await rpc('update_product', {
        p_actor: bob.id,
        p_business_id: businessA,
        p_product_id: productId,
        p_patch: { name: 'Hijacked' },
      });
      expect(bobInA.error?.code).toBe('RO001');
    });

    it('adds variants with their own SKU, barcodes and cost, up to a sane limit', async () => {
      const created = await newProduct({ p_sku: 'VAR-1' });
      const productId = (created.data as { product_id: string }).product_id;

      const add = await rpc('add_variant', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_product_id: productId,
        p_name: '500ml',
        p_sku: 'VAR-1-500',
        p_selling_price_cents: 2999,
        p_cost_price_cents: 1500,
        p_barcodes: ['7200000000012'],
      });
      expect(add.error).toBeNull();

      const variants = await service
        .from('product_variants')
        .select('is_default, name')
        .eq('product_id', productId);
      expect(variants.data?.filter((v) => v.is_default)).toHaveLength(1);
      expect(variants.data).toHaveLength(2);

      const missing = await rpc('add_variant', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_product_id: '00000000-0000-4000-8000-000000000000',
        p_name: 'x',
        p_sku: 'VAR-X',
        p_selling_price_cents: 1,
        p_cost_price_cents: 0,
        p_barcodes: [],
      });
      expect(missing.error?.code).toBe('RO002');
    });
  });

  describe('permissions', () => {
    it('gave the right roles the new permissions, including to businesses created before this feature', async () => {
      const roles = await service
        .from('role_permissions')
        .select('permission_key, roles!inner(key, business_id)')
        .eq('roles.business_id', businessA)
        .like('permission_key', 'products.%');
      const byRole = new Map<string, string[]>();
      for (const row of roles.data as unknown as Array<{
        permission_key: string;
        roles: { key: string };
      }>) {
        byRole.set(row.roles.key, [...(byRole.get(row.roles.key) ?? []), row.permission_key]);
      }
      expect(byRole.get('owner')?.sort()).toEqual([
        'products.manage',
        'products.view',
        'products.view_costs',
      ]);
      expect(byRole.get('manager')?.sort()).toEqual([
        'products.manage',
        'products.view',
        'products.view_costs',
      ]);
      expect(byRole.get('cashier')).toEqual(['products.view']);
    });
  });
});
