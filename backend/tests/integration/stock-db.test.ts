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
 * Branch stock at the DATABASE level: the append-only ledger, the guarantees
 * the SQL functions give (no negative manual stock, one reversal each, safe
 * under concurrency) and who can see what.
 */
describe('stock database', () => {
  let local: LocalSupabase;
  let service: SupabaseClient;
  let alice: TestUser; // owner of A
  let bob: TestUser; // owner of B
  let cara: TestUser; // cashier in A
  let dan: TestUser; // manager in A, limited to the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string; // second branch of A
  let aliceDb: SupabaseClient;
  let bobDb: SupabaseClient;
  let caraDb: SupabaseClient;

  const rpc = (fn: string, args: Record<string, unknown>) => service.rpc(fn, args);

  const sku = () => `STK-${Math.random().toString(36).slice(2, 10)}`;

  const newVariant = async (
    options: { business?: string; actor?: TestUser; trackStock?: boolean; cost?: number } = {},
  ) => {
    const business = options.business ?? businessA;
    const actor = options.actor ?? alice;
    const { data: tax } = await service
      .from('tax_categories')
      .select('id')
      .eq('business_id', business)
      .eq('treatment', 'standard')
      .single();
    const { data, error } = await rpc('create_product', {
      p_actor: actor.id,
      p_business_id: business,
      p_name: `Item ${Math.random().toString(36).slice(2, 6)}`,
      p_description: null,
      p_category_id: null,
      p_tax_category_id: (tax as { id: string }).id,
      p_unit: 'each',
      p_track_stock: options.trackStock ?? true,
      p_sku: sku(),
      p_variant_name: '',
      p_selling_price_cents: 1000,
      p_cost_price_cents: options.cost ?? 400,
      p_barcodes: [],
    });
    expect(error).toBeNull();
    return (data as { variant_id: string }).variant_id;
  };

  const move = (
    variant: string,
    delta: number,
    reason: string,
    options: { branch?: string; actor?: TestUser; business?: string; note?: string | null } = {},
  ) =>
    rpc('record_stock_movement', {
      p_actor: (options.actor ?? alice).id,
      p_business_id: options.business ?? businessA,
      p_branch_id: options.branch ?? mainA,
      p_variant_id: variant,
      p_delta: delta,
      p_reason: reason,
      p_note: options.note ?? null,
    });

  const level = async (variant: string, branch = mainA) => {
    const { data } = await service
      .from('stock_levels')
      .select('quantity')
      .eq('variant_id', variant)
      .eq('branch_id', branch)
      .maybeSingle();
    return data ? Number((data as { quantity: string }).quantity) : null;
  };

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    [alice, bob, cara, dan] = await Promise.all([
      createTestUser(local, 'stk-alice'),
      createTestUser(local, 'stk-bob'),
      createTestUser(local, 'stk-cara'),
      createTestUser(local, 'stk-dan'),
    ]);
    businessA = await createBusinessFor(local, alice, 'Stock Alpha');
    businessB = await createBusinessFor(local, bob, 'Stock Bravo');

    const main = await service.from('branches').select('id').eq('business_id', businessA).single();
    mainA = (main.data as { id: string }).id;
    const shop = await service
      .from('branches')
      .insert({ business_id: businessA, name: 'Shop two', code: 'TWO' })
      .select('id')
      .single();
    shopA = (shop.data as { id: string }).id;

    const roleId = async (key: string) =>
      (
        (
          await service
            .from('roles')
            .select('id')
            .eq('business_id', businessA)
            .eq('key', key)
            .single()
        ).data as { id: string }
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
    bobDb = clientFor(local, bob.token);
    caraDb = clientFor(local, cara.token);
  });

  describe('recording movements', () => {
    it('adds stock, tracks the running level and keeps decimals', async () => {
      const v = await newVariant();
      const opening = await move(v, 10, 'opening_balance');
      expect(opening.error).toBeNull();
      expect(opening.data).toMatchObject({ quantity_after: 10 });

      expect((await move(v, 2.5, 'stock_in')).error).toBeNull();
      expect((await move(v, -0.75, 'damaged')).error).toBeNull();
      expect(await level(v)).toBe(11.75);
    });

    it('stores the cost per unit at the time, and an audit entry', async () => {
      const v = await newVariant({ cost: 777 });
      const { data } = await move(v, 3, 'stock_in');
      const id = (data as { movement_id: string }).movement_id;

      const row = await service
        .from('stock_movements')
        .select('unit_cost_cents, actor_user_id')
        .eq('id', id)
        .single();
      expect(row.data).toMatchObject({ unit_cost_cents: 777, actor_user_id: alice.id });

      const audit = await service
        .from('audit_log')
        .select('action')
        .eq('entity_id', id)
        .eq('entity_type', 'stock_movement');
      expect(audit.data).toEqual([{ action: 'stock.stock_in' }]);
    });

    it('refuses to take more than is in stock, and changes nothing', async () => {
      const v = await newVariant();
      await move(v, 4, 'stock_in');
      const { error } = await move(v, -5, 'lost');
      expect(error?.code).toBe('RO003');
      expect(error?.message).toContain('Only 4 in stock');
      expect(await level(v)).toBe(4);
    });

    it('checks the direction and the details for each reason', async () => {
      const v = await newVariant();
      expect((await move(v, -1, 'stock_in')).error?.code).toBe('RO004');
      expect((await move(v, 1, 'damaged')).error?.code).toBe('RO004');
      expect((await move(v, 0, 'stock_in')).error?.code).toBe('RO004');
      expect((await move(v, 1.0005, 'stock_in')).error?.code).toBe('RO004');
      expect((await move(v, 1, 'sold')).error?.code).toBe('RO004');
      expect((await move(v, 1, 'reversal')).error?.code).toBe('RO004');

      // A correction must say why.
      expect((await move(v, 1, 'correction')).error?.code).toBe('RO004');
      expect((await move(v, 1, 'correction', { note: '   ' })).error?.code).toBe('RO004');
      expect((await move(v, 1, 'correction', { note: 'Recount' })).error).toBeNull();
      expect((await move(v, 1, 'stock_in', { note: 'x'.repeat(501) })).error?.code).toBe('RO004');
    });

    it('allows opening stock only once per item and branch', async () => {
      const v = await newVariant();
      expect((await move(v, 5, 'opening_balance')).error).toBeNull();
      const again = await move(v, 5, 'opening_balance');
      expect(again.error?.code).toBe('RO003');
      expect(again.error?.message).toContain('already set');
      // A different branch has its own opening stock.
      expect((await move(v, 2, 'opening_balance', { branch: shopA })).error).toBeNull();
    });

    it('refuses untracked products, unknown items and inactive branches', async () => {
      const untracked = await newVariant({ trackStock: false });
      const r1 = await move(untracked, 1, 'stock_in');
      expect(r1.error?.code).toBe('RO003');
      expect(r1.error?.message).toContain('not tracked');

      const missing = await move('00000000-0000-0000-0000-000000000000', 1, 'stock_in');
      expect(missing.error?.code).toBe('RO002');

      const v = await newVariant();
      await service.from('branches').update({ is_active: false }).eq('id', shopA);
      const inactive = await move(v, 1, 'stock_in', { branch: shopA });
      await service.from('branches').update({ is_active: true }).eq('id', shopA);
      expect(inactive.error?.code).toBe('RO003');
    });

    it('never lets concurrent removals push stock below zero', async () => {
      const v = await newVariant();
      await move(v, 10, 'stock_in');
      const results = await Promise.all(Array.from({ length: 15 }, () => move(v, -1, 'damaged')));
      expect(results.filter((r) => !r.error)).toHaveLength(10);
      expect(results.filter((r) => r.error?.code === 'RO003')).toHaveLength(5);
      expect(await level(v)).toBe(0);

      const ledger = await service
        .from('stock_movements')
        .select('quantity_delta')
        .eq('variant_id', v)
        .eq('branch_id', mainA);
      const sum = (ledger.data as Array<{ quantity_delta: string }>).reduce(
        (total, row) => total + Number(row.quantity_delta),
        0,
      );
      expect(sum).toBe(0); // the level always equals the sum of the ledger
    });
  });

  describe('who may change stock', () => {
    it('refuses a cashier, an outsider and a manager of another branch', async () => {
      const v = await newVariant();
      expect((await move(v, 1, 'stock_in', { actor: cara })).error?.code).toBe('RO001');
      expect((await move(v, 1, 'stock_in', { actor: bob })).error?.code).toBe('RO001');
      // Dan manages only the second branch.
      const wrongBranch = await move(v, 1, 'stock_in', { actor: dan });
      expect(wrongBranch.error?.code).toBe('RO001');
      expect(wrongBranch.error?.message).toContain('access to this branch');
      expect((await move(v, 1, 'stock_in', { actor: dan, branch: shopA })).error).toBeNull();
    });

    it('cannot touch another business by passing its ids', async () => {
      const theirs = await newVariant({ business: businessB, actor: bob });
      const { data: branchB } = await service
        .from('branches')
        .select('id')
        .eq('business_id', businessB)
        .single();
      const branch = (branchB as { id: string }).id;

      // Alice, an owner of A, aiming at B's item and branch.
      const asAliceOnB = await move(theirs, 1, 'stock_in', {
        business: businessB,
        branch,
      });
      expect(asAliceOnB.error?.code).toBe('RO001');
      // Alice's own business with B's item.
      expect((await move(theirs, 1, 'stock_in')).error?.code).toBe('RO002');
      // Alice's own business with B's branch.
      const mine = await newVariant();
      expect((await move(mine, 1, 'stock_in', { branch })).error?.code).toBe('RO002');
      expect(await level(theirs, branch)).toBeNull();
    });
  });

  describe('reversals', () => {
    it('undoes a movement with a new one, once, and keeps the original', async () => {
      const v = await newVariant();
      const added = await move(v, 6, 'stock_in');
      const id = (added.data as { movement_id: string }).movement_id;

      const reversed = await rpc('reverse_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_movement_id: id,
        p_note: 'Entered by mistake',
      });
      expect(reversed.error).toBeNull();
      expect(await level(v)).toBe(0);

      const ledger = await service
        .from('stock_movements')
        .select('reason, quantity_delta, reverses_movement_id')
        .eq('variant_id', v)
        .order('created_at');
      expect(ledger.data).toEqual([
        { reason: 'stock_in', quantity_delta: 6, reverses_movement_id: null },
        { reason: 'reversal', quantity_delta: -6, reverses_movement_id: id },
      ]);

      const twice = await rpc('reverse_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_movement_id: id,
        p_note: null,
      });
      expect(twice.error?.code).toBe('RO003');
      expect(twice.error?.message).toContain('already been reversed');

      const reversalId = (reversed.data as { movement_id: string }).movement_id;
      const ofReversal = await rpc('reverse_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_movement_id: reversalId,
        p_note: null,
      });
      expect(ofReversal.error?.code).toBe('RO003');
    });

    it('refuses a reversal that would leave negative stock', async () => {
      const v = await newVariant();
      const added = await move(v, 5, 'stock_in');
      await move(v, -4, 'damaged');
      const { error } = await rpc('reverse_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_movement_id: (added.data as { movement_id: string }).movement_id,
        p_note: null,
      });
      expect(error?.code).toBe('RO003');
      expect(await level(v)).toBe(1);
    });

    it('is permission checked and tenant scoped', async () => {
      const v = await newVariant();
      const added = await move(v, 2, 'stock_in');
      const id = (added.data as { movement_id: string }).movement_id;
      const attempt = (actor: TestUser, business = businessA) =>
        rpc('reverse_stock_movement', {
          p_actor: actor.id,
          p_business_id: business,
          p_movement_id: id,
          p_note: null,
        });
      expect((await attempt(cara)).error?.code).toBe('RO001');
      expect((await attempt(dan)).error?.code).toBe('RO001'); // other branch
      expect((await attempt(bob, businessB)).error?.code).toBe('RO002'); // not in B
      expect(await level(v)).toBe(2);
    });
  });

  describe('append-only ledger', () => {
    it('cannot be edited or deleted, even by the service role', async () => {
      const v = await newVariant();
      const added = await move(v, 1, 'stock_in');
      const id = (added.data as { movement_id: string }).movement_id;

      const update = await service.from('stock_movements').update({ note: 'edited' }).eq('id', id);
      expect(update.error).not.toBeNull();
      const del = await service.from('stock_movements').delete().eq('id', id);
      expect(del.error).not.toBeNull();
    });

    it('browsers cannot write stock tables at all', async () => {
      const v = await newVariant();
      await move(v, 3, 'stock_in');

      const insert = await aliceDb.from('stock_movements').insert({
        business_id: businessA,
        branch_id: mainA,
        variant_id: v,
        quantity_delta: 100,
        quantity_after: 100,
        reason: 'stock_in',
        actor_user_id: alice.id,
      });
      expect(insert.error).not.toBeNull();

      const update = await aliceDb
        .from('stock_levels')
        .update({ quantity: 999 })
        .eq('variant_id', v);
      expect(update.error).not.toBeNull();
      expect(await level(v)).toBe(3);

      const call = await aliceDb.rpc('record_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_branch_id: mainA,
        p_variant_id: v,
        p_delta: 50,
        p_reason: 'stock_in',
        p_note: null,
      });
      expect(call.error).not.toBeNull();
      expect(await level(v)).toBe(3);
    });
  });

  describe('reading stock (RLS)', () => {
    it('shows levels and history to members, but never across businesses', async () => {
      const v = await newVariant();
      await move(v, 8, 'stock_in');

      const own = await caraDb.from('stock_levels').select('quantity').eq('variant_id', v);
      expect(own.data).toHaveLength(1);
      const history = await caraDb.from('stock_movements').select('id').eq('variant_id', v);
      expect(history.data).toHaveLength(1);

      const outsider = await bobDb.from('stock_levels').select('quantity').eq('variant_id', v);
      expect(outsider.data).toEqual([]);
      const outsiderHistory = await bobDb.from('stock_movements').select('id').eq('variant_id', v);
      expect(outsiderHistory.data).toEqual([]);
    });

    it('limits a branch-restricted person to their own branches', async () => {
      const v = await newVariant();
      await move(v, 5, 'stock_in', { branch: mainA });
      await move(v, 7, 'stock_in', { branch: shopA });

      const danDb = clientFor(local, dan.token);
      const { data } = await danDb.from('stock_levels').select('branch_id').eq('variant_id', v);
      expect(data).toEqual([{ branch_id: shopA }]);
    });
  });

  describe('search_stock and stock_summary', () => {
    let tracked: string;
    let productName: string;

    beforeAll(async () => {
      tracked = await newVariant({ cost: 1000 });
      const row = await service
        .from('product_variants')
        .select('products(name)')
        .eq('id', tracked)
        .single();
      productName = (row.data as unknown as { products: { name: string } }).products.name;
      await move(tracked, 3, 'opening_balance');
      await rpc('set_reorder_level', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_branch_id: mainA,
        p_variant_id: tracked,
        p_level: 5,
      });
    });

    const search = (db: SupabaseClient, args: Record<string, unknown> = {}) =>
      db.rpc('search_stock', {
        p_business_id: businessA,
        p_branch_id: mainA,
        p_query: productName,
        ...args,
      });

    it('returns level, low flag and value to someone who can see costs', async () => {
      const { data, error } = await search(aliceDb);
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      expect((data as Array<Record<string, unknown>>)[0]).toMatchObject({
        variant_id: tracked,
        quantity: 3,
        reorder_level: 5,
        is_low: true,
        cost_price_cents: 1000,
        value_cents: 3000,
        total_count: 1,
      });
    });

    it('hides cost and value from a cashier', async () => {
      const { data } = await search(caraDb);
      expect((data as Array<Record<string, unknown>>)[0]).toMatchObject({
        quantity: 3,
        cost_price_cents: null,
        value_cents: null,
      });
    });

    it('filters low and out-of-stock items', async () => {
      expect((await search(aliceDb, { p_status: 'low' })).data).toHaveLength(1);
      expect((await search(aliceDb, { p_status: 'out' })).data).toHaveLength(0);

      const empty = await newVariant();
      const { data } = await aliceDb.rpc('search_stock', {
        p_business_id: businessA,
        p_branch_id: mainA,
        p_query: null,
        p_status: 'out',
        p_limit: 100,
      });
      expect((data as Array<{ variant_id: string }>).map((r) => r.variant_id)).toContain(empty);
    });

    it('treats search text literally and ignores other businesses', async () => {
      const wildcard = await search(aliceDb, { p_query: '%' });
      expect(wildcard.data).toEqual([]);
      const foreign = await bobDb.rpc('search_stock', {
        p_business_id: businessA,
        p_branch_id: mainA,
        p_query: productName,
      });
      expect(foreign.data).toEqual([]);
    });

    it('summarises a branch, with value only for people who can see costs', async () => {
      const owner = await aliceDb.rpc('stock_summary', {
        p_business_id: businessA,
        p_branch_id: mainA,
      });
      const row = (owner.data as Array<Record<string, number | null>>)[0];
      expect(row.item_count).toBeGreaterThan(0);
      expect(row.low_count).toBeGreaterThanOrEqual(1);
      expect(row.value_cents).toBeGreaterThanOrEqual(3000);

      const cashier = await caraDb.rpc('stock_summary', {
        p_business_id: businessA,
        p_branch_id: mainA,
      });
      expect((cashier.data as Array<Record<string, number | null>>)[0].value_cents).toBeNull();
    });
  });

  describe('reorder levels', () => {
    it('can be set and cleared, with validation and permission checks', async () => {
      const v = await newVariant();
      const set = (level: number | null, actor = alice) =>
        rpc('set_reorder_level', {
          p_actor: actor.id,
          p_business_id: businessA,
          p_branch_id: mainA,
          p_variant_id: v,
          p_level: level,
        });

      expect((await set(2.5)).error).toBeNull();
      const stored = await service
        .from('stock_levels')
        .select('reorder_level')
        .eq('variant_id', v)
        .single();
      expect(Number((stored.data as { reorder_level: string }).reorder_level)).toBe(2.5);

      expect((await set(null)).error).toBeNull();
      expect((await set(-1)).error?.code).toBe('RO004');
      expect((await set(1, cara)).error?.code).toBe('RO001');
    });
  });

  describe('permissions for new businesses', () => {
    it('gives owners and managers the right stock permissions, cashiers view only', async () => {
      const { data } = await service
        .from('role_permissions')
        .select('permission_key, roles!inner(key, business_id)')
        .eq('roles.business_id', businessA)
        .like('permission_key', 'inventory.%');
      const rows = data as unknown as Array<{ permission_key: string; roles: { key: string } }>;
      const byRole = (key: string) =>
        rows
          .filter((r) => r.roles.key === key)
          .map((r) => r.permission_key)
          .sort();
      expect(byRole('owner')).toEqual(['inventory.adjust', 'inventory.view']);
      expect(byRole('manager')).toEqual(['inventory.adjust', 'inventory.view']);
      expect(byRole('cashier')).toEqual(['inventory.view']);
    });
  });
});
