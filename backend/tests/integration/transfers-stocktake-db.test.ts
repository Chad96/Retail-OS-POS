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
 * Transfers between branches and stocktakes at the DATABASE level: every unit
 * that moves is a ledger line, sends are all-or-nothing, double receipts are
 * impossible, and a stocktake only adjusts the difference it found.
 */
describe('transfers and stocktakes (database)', () => {
  let local: LocalSupabase;
  let service: SupabaseClient;
  let alice: TestUser; // owner of A
  let bob: TestUser; // owner of B
  let cara: TestUser; // cashier in A
  let dan: TestUser; // manager in A, limited to the second branch
  let businessA: string;
  let businessB: string;
  let mainA: string;
  let shopA: string;
  let depotA: string;
  let mainB: string;
  let categoryA: string;
  let caraDb: SupabaseClient;
  let bobDb: SupabaseClient;
  let danDb: SupabaseClient;

  const rpc = (fn: string, args: Record<string, unknown>) => service.rpc(fn, args);
  const sku = () => `TS-${Math.random().toString(36).slice(2, 10)}`;

  const newVariant = async (
    options: { business?: string; actor?: TestUser; trackStock?: boolean; category?: string } = {},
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
      p_category_id: options.category ?? null,
      p_tax_category_id: (tax as { id: string }).id,
      p_unit: 'each',
      p_track_stock: options.trackStock ?? true,
      p_sku: sku(),
      p_variant_name: '',
      p_selling_price_cents: 1000,
      p_cost_price_cents: 400,
      p_barcodes: [],
    });
    expect(error).toBeNull();
    return (data as { variant_id: string }).variant_id;
  };

  const stock = (variant: string, delta: number, branch = mainA) =>
    rpc('record_stock_movement', {
      p_actor: alice.id,
      p_business_id: businessA,
      p_branch_id: branch,
      p_variant_id: variant,
      p_delta: delta,
      p_reason: delta > 0 ? 'stock_in' : 'damaged',
      p_note: null,
    });

  const level = async (variant: string, branch: string) => {
    const { data } = await service
      .from('stock_levels')
      .select('quantity')
      .eq('variant_id', variant)
      .eq('branch_id', branch)
      .maybeSingle();
    return data ? Number((data as { quantity: string }).quantity) : 0;
  };

  const send = (
    items: Array<{ variantId: string; quantity: number }>,
    options: {
      from?: string;
      to?: string;
      actor?: TestUser;
      business?: string;
      note?: string | null;
    } = {},
  ) =>
    rpc('create_stock_transfer', {
      p_actor: (options.actor ?? alice).id,
      p_business_id: options.business ?? businessA,
      p_from_branch_id: options.from ?? mainA,
      p_to_branch_id: options.to ?? shopA,
      p_note: options.note ?? null,
      p_items: items,
    });

  const receive = (
    transfer: string,
    items: Array<{ variantId: string; quantity: number }> | null = null,
    actor = alice,
    business = businessA,
  ) =>
    rpc('receive_stock_transfer', {
      p_actor: actor.id,
      p_business_id: business,
      p_transfer_id: transfer,
      p_items: items,
    });

  const cancel = (transfer: string, actor = alice, business = businessA) =>
    rpc('cancel_stock_transfer', {
      p_actor: actor.id,
      p_business_id: business,
      p_transfer_id: transfer,
    });

  const transferStatus = async (id: string) =>
    (
      (await service.from('stock_transfers').select('status').eq('id', id).single()).data as {
        status: string;
      }
    ).status;

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    [alice, bob, cara, dan] = await Promise.all([
      createTestUser(local, 'ts-alice'),
      createTestUser(local, 'ts-bob'),
      createTestUser(local, 'ts-cara'),
      createTestUser(local, 'ts-dan'),
    ]);
    businessA = await createBusinessFor(local, alice, 'Transfer Alpha');
    businessB = await createBusinessFor(local, bob, 'Transfer Bravo');

    const branchId = async (business: string) =>
      (
        (await service.from('branches').select('id').eq('business_id', business).single()).data as {
          id: string;
        }
      ).id;
    mainA = await branchId(businessA);
    mainB = await branchId(businessB);
    const addBranch = async (name: string, code: string) =>
      (
        (
          await service
            .from('branches')
            .insert({ business_id: businessA, name, code })
            .select('id')
            .single()
        ).data as { id: string }
      ).id;
    shopA = await addBranch('Shop two', 'TWO');
    depotA = await addBranch('Depot', 'DEP');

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

    categoryA = (
      (
        await service
          .from('categories')
          .insert({ business_id: businessA, name: 'Counted drinks' })
          .select('id')
          .single()
      ).data as { id: string }
    ).id;

    caraDb = clientFor(local, cara.token);
    bobDb = clientFor(local, bob.token);
    danDb = clientFor(local, dan.token);
  });

  describe('sending a transfer', () => {
    it('takes stock out of the source branch and records it as in transit', async () => {
      const a = await newVariant();
      const b = await newVariant();
      await stock(a, 10);
      await stock(b, 4);

      const { data, error } = await send(
        [
          { variantId: a, quantity: 3 },
          { variantId: b, quantity: 1.5 },
        ],
        { note: 'Restock the shop' },
      );
      expect(error).toBeNull();
      const transfer = data as string;

      expect(await level(a, mainA)).toBe(7);
      expect(await level(b, mainA)).toBe(2.5);
      expect(await level(a, shopA)).toBe(0); // nothing arrives until it is received
      expect(await transferStatus(transfer)).toBe('in_transit');

      const moves = await service
        .from('stock_movements')
        .select('reason, quantity_delta, source_type, source_id, branch_id')
        .eq('source_id', transfer)
        .order('quantity_delta');
      expect(moves.data).toEqual([
        {
          reason: 'transfer_out',
          quantity_delta: -3,
          source_type: 'transfer',
          source_id: transfer,
          branch_id: mainA,
        },
        {
          reason: 'transfer_out',
          quantity_delta: -1.5,
          source_type: 'transfer',
          source_id: transfer,
          branch_id: mainA,
        },
      ]);

      const audit = await service
        .from('audit_log')
        .select('action')
        .eq('entity_id', transfer)
        .eq('entity_type', 'stock_transfer');
      expect(audit.data).toEqual([{ action: 'stock_transfer.sent' }]);
    });

    it('is all or nothing: one short item refuses the whole transfer', async () => {
      const plenty = await newVariant();
      const scarce = await newVariant();
      await stock(plenty, 10);
      await stock(scarce, 1);

      const { error } = await send([
        { variantId: plenty, quantity: 5 },
        { variantId: scarce, quantity: 2 },
      ]);
      expect(error?.code).toBe('RO003');
      expect(error?.message).toContain('Only 1 in stock');
      expect(await level(plenty, mainA)).toBe(10);
      expect(await level(scarce, mainA)).toBe(1);

      const orphan = await service
        .from('stock_transfers')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', businessA)
        .eq('note', 'orphan-check');
      expect(orphan.count).toBe(0);
    });

    it('validates the request', async () => {
      const v = await newVariant();
      await stock(v, 5);
      const untracked = await newVariant({ trackStock: false });

      expect((await send([{ variantId: v, quantity: 1 }], { to: mainA })).error?.code).toBe(
        'RO004',
      );
      expect((await send([])).error?.code).toBe('RO004');
      expect((await send([{ variantId: v, quantity: 0 }])).error?.code).toBe('RO004');
      expect((await send([{ variantId: v, quantity: -1 }])).error?.code).toBe('RO004');
      expect((await send([{ variantId: v, quantity: 1.0005 }])).error?.code).toBe('RO004');
      expect(
        (
          await send([
            { variantId: v, quantity: 1 },
            { variantId: v, quantity: 1 },
          ])
        ).error?.code,
      ).toBe('RO004');
      expect((await send([{ variantId: 'not-a-uuid', quantity: 1 }])).error?.code).toBe('RO004');
      expect((await send([{ variantId: untracked, quantity: 1 }])).error?.code).toBe('RO003');
      expect(
        (await send([{ variantId: '00000000-0000-0000-0000-000000000000', quantity: 1 }])).error
          ?.code,
      ).toBe('RO002');
      expect(await level(v, mainA)).toBe(5);
    });

    it('needs permission, and access to the source branch (not the destination)', async () => {
      const v = await newVariant();
      await stock(v, 5);
      await stock(v, 5, shopA);

      expect((await send([{ variantId: v, quantity: 1 }], { actor: cara })).error?.code).toBe(
        'RO001',
      );
      expect((await send([{ variantId: v, quantity: 1 }], { actor: bob })).error?.code).toBe(
        'RO001',
      );
      // Dan only works in the second branch: he cannot send from the first...
      const wrong = await send([{ variantId: v, quantity: 1 }], { actor: dan });
      expect(wrong.error?.code).toBe('RO001');
      // ...but can send from it to a branch he does not work in.
      const ok = await send([{ variantId: v, quantity: 1 }], {
        actor: dan,
        from: shopA,
        to: depotA,
      });
      expect(ok.error).toBeNull();
    });

    it('cannot reach into another business', async () => {
      const mine = await newVariant();
      await stock(mine, 5);
      const theirs = await newVariant({ business: businessB, actor: bob });

      expect((await send([{ variantId: mine, quantity: 1 }], { to: mainB })).error?.code).toBe(
        'RO002',
      );
      expect(
        (await send([{ variantId: theirs, quantity: 1 }], { business: businessB })).error?.code,
      ).toBe('RO001'); // Alice is not a member of B
      expect((await send([{ variantId: theirs, quantity: 1 }])).error?.code).toBe('RO002');
    });
  });

  describe('receiving a transfer', () => {
    it('adds what arrived to the destination branch', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const transfer = (await send([{ variantId: v, quantity: 4 }])).data as string;

      const { data, error } = await receive(transfer);
      expect(error).toBeNull();
      expect(data).toEqual({ short_items: 0 });
      expect(await level(v, mainA)).toBe(6);
      expect(await level(v, shopA)).toBe(4);
      expect(await transferStatus(transfer)).toBe('received');

      const moves = await service
        .from('stock_movements')
        .select('reason, quantity_delta, branch_id')
        .eq('source_id', transfer)
        .order('quantity_delta');
      expect(moves.data).toEqual([
        { reason: 'transfer_out', quantity_delta: -4, branch_id: mainA },
        { reason: 'transfer_in', quantity_delta: 4, branch_id: shopA },
      ]);
    });

    it('records a shortfall and receives only what arrived', async () => {
      const a = await newVariant();
      const b = await newVariant();
      await stock(a, 10);
      await stock(b, 10);
      const transfer = (
        await send([
          { variantId: a, quantity: 5 },
          { variantId: b, quantity: 5 },
        ])
      ).data as string;

      const { data, error } = await receive(transfer, [
        { variantId: a, quantity: 3 },
        { variantId: b, quantity: 0 },
      ]);
      expect(error).toBeNull();
      expect(data).toEqual({ short_items: 2 });
      expect(await level(a, shopA)).toBe(3);
      expect(await level(b, shopA)).toBe(0);

      const items = await service
        .from('stock_transfer_items')
        .select('variant_id, quantity_sent, quantity_received')
        .eq('transfer_id', transfer)
        .order('quantity_received');
      expect(items.data).toEqual(
        expect.arrayContaining([
          { variant_id: a, quantity_sent: 5, quantity_received: 3 },
          { variant_id: b, quantity_sent: 5, quantity_received: 0 },
        ]),
      );
    });

    it('refuses more than was sent, unknown items and bad numbers', async () => {
      const v = await newVariant();
      const other = await newVariant();
      await stock(v, 10);
      const transfer = (await send([{ variantId: v, quantity: 4 }])).data as string;

      expect((await receive(transfer, [{ variantId: v, quantity: 5 }])).error?.code).toBe('RO004');
      expect((await receive(transfer, [{ variantId: other, quantity: 1 }])).error?.code).toBe(
        'RO004',
      );
      expect((await receive(transfer, [{ variantId: v, quantity: -1 }])).error?.code).toBe('RO004');
      expect((await receive(transfer, [{ variantId: v, quantity: 1.0005 }])).error?.code).toBe(
        'RO004',
      );
      // Nothing changed, so it can still be received properly.
      expect(await transferStatus(transfer)).toBe('in_transit');
      expect(await level(v, shopA)).toBe(0);
      expect((await receive(transfer)).error).toBeNull();
    });

    it('can happen only once, even when two people try at the same moment', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const transfer = (await send([{ variantId: v, quantity: 6 }])).data as string;

      const results = await Promise.all(Array.from({ length: 6 }, () => receive(transfer)));
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      expect(results.filter((r) => r.error?.code === 'RO003')).toHaveLength(5);
      expect(await level(v, shopA)).toBe(6); // not 36
    });

    it('needs access to the destination branch', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const toDepot = (await send([{ variantId: v, quantity: 2 }], { to: depotA })).data as string;

      const denied = await receive(toDepot, null, dan);
      expect(denied.error?.code).toBe('RO001'); // Dan works in the second branch only
      expect((await receive(toDepot, null, cara)).error?.code).toBe('RO001'); // cashier
      expect((await receive(toDepot)).error).toBeNull();
    });

    it('is tenant scoped', async () => {
      const v = await newVariant();
      await stock(v, 5);
      const transfer = (await send([{ variantId: v, quantity: 1 }])).data as string;
      expect((await receive(transfer, null, bob, businessB)).error?.code).toBe('RO002');
      expect((await receive(transfer, null, bob)).error?.code).toBe('RO001');
      expect(await transferStatus(transfer)).toBe('in_transit');
    });
  });

  describe('cancelling a transfer', () => {
    it('puts the stock back in the source branch', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const transfer = (await send([{ variantId: v, quantity: 7 }])).data as string;
      expect(await level(v, mainA)).toBe(3);

      expect((await cancel(transfer)).error).toBeNull();
      expect(await level(v, mainA)).toBe(10);
      expect(await level(v, shopA)).toBe(0);
      expect(await transferStatus(transfer)).toBe('cancelled');

      const reasons = await service
        .from('stock_movements')
        .select('reason')
        .eq('source_id', transfer)
        .order('created_at');
      expect(reasons.data).toEqual([{ reason: 'transfer_out' }, { reason: 'transfer_cancelled' }]);
    });

    it('cannot follow a receipt or a cancellation, and receiving after it is refused', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const received = (await send([{ variantId: v, quantity: 2 }])).data as string;
      await receive(received);
      expect((await cancel(received)).error?.code).toBe('RO003');

      const cancelled = (await send([{ variantId: v, quantity: 2 }])).data as string;
      await cancel(cancelled);
      expect((await cancel(cancelled)).error?.code).toBe('RO003');
      expect((await receive(cancelled)).error?.code).toBe('RO003');
      expect(await level(v, mainA)).toBe(8);
      expect(await level(v, shopA)).toBe(2);
    });

    it('can be done by either branch, but not by a cashier or an outsider', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const transfer = (await send([{ variantId: v, quantity: 2 }])).data as string;
      expect((await cancel(transfer, cara)).error?.code).toBe('RO001');
      expect((await cancel(transfer, bob, businessB)).error?.code).toBe('RO002');
      // Dan works in the destination branch, so he may refuse the delivery.
      expect((await cancel(transfer, dan)).error).toBeNull();
      expect(await level(v, mainA)).toBe(10);
    });

    it('is refused for someone with no access to either branch', async () => {
      const v = await newVariant();
      await stock(v, 5);
      const transfer = (await send([{ variantId: v, quantity: 1 }], { to: depotA })).data as string;
      // Dan only has the second branch; this transfer is main -> depot.
      expect((await cancel(transfer, dan)).error?.code).toBe('RO001');
    });
  });

  describe('the ledger', () => {
    it('keeps transfer movements out of one-by-one reversal', async () => {
      const v = await newVariant();
      await stock(v, 10);
      const transfer = (await send([{ variantId: v, quantity: 2 }])).data as string;
      const move = await service
        .from('stock_movements')
        .select('id')
        .eq('source_id', transfer)
        .single();

      const { error } = await rpc('reverse_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_movement_id: (move.data as { id: string }).id,
        p_note: null,
      });
      expect(error?.code).toBe('RO003');
      expect(error?.message).toContain('belongs to a transfer or stocktake');
      expect(await level(v, mainA)).toBe(8);
    });

    it('still reverses ordinary adjustments', async () => {
      const v = await newVariant();
      const added = await stock(v, 3);
      const { error } = await rpc('reverse_stock_movement', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_movement_id: (added.data as { movement_id: string }).movement_id,
        p_note: null,
      });
      expect(error).toBeNull();
      expect(await level(v, mainA)).toBe(0);
    });

    it('keeps each branch level equal to the sum of its ledger after many operations', async () => {
      const v = await newVariant();
      await stock(v, 20);
      const t1 = (await send([{ variantId: v, quantity: 8 }])).data as string;
      await receive(t1, [{ variantId: v, quantity: 6 }]);
      const t2 = (await send([{ variantId: v, quantity: 5 }], { from: mainA, to: depotA }))
        .data as string;
      await cancel(t2);

      for (const branch of [mainA, shopA, depotA]) {
        const ledger = await service
          .from('stock_movements')
          .select('quantity_delta')
          .eq('variant_id', v)
          .eq('branch_id', branch);
        const sum = (ledger.data as Array<{ quantity_delta: string }>).reduce(
          (total, row) => total + Number(row.quantity_delta),
          0,
        );
        expect(await level(v, branch)).toBe(sum);
      }
      expect(await level(v, mainA)).toBe(12);
      expect(await level(v, shopA)).toBe(6);
    });
  });

  describe('who can read transfers (RLS)', () => {
    it('shows a transfer to people who can use either branch, never across businesses', async () => {
      const v = await newVariant();
      await stock(v, 5);
      const transfer = (await send([{ variantId: v, quantity: 1 }])).data as string;
      const read = (db: SupabaseClient) =>
        db.from('stock_transfers').select('id').eq('id', transfer);
      const items = (db: SupabaseClient) =>
        db.from('stock_transfer_items').select('id').eq('transfer_id', transfer);

      expect((await read(caraDb)).data).toHaveLength(1);
      expect((await items(caraDb)).data).toHaveLength(1);
      // Dan has the destination branch only.
      expect((await read(danDb)).data).toHaveLength(1);
      expect((await read(bobDb)).data).toEqual([]);
      expect((await items(bobDb)).data).toEqual([]);

      // A transfer between two branches Dan cannot use is invisible to him.
      const hidden = (await send([{ variantId: v, quantity: 1 }], { to: depotA })).data as string;
      expect((await danDb.from('stock_transfers').select('id').eq('id', hidden)).data).toEqual([]);
    });

    it('cannot be written or deleted from a browser, or deleted by the backend', async () => {
      const v = await newVariant();
      await stock(v, 5);
      const transfer = (await send([{ variantId: v, quantity: 1 }])).data as string;
      const aliceDb = clientFor(local, alice.token);

      const insert = await aliceDb.from('stock_transfers').insert({
        business_id: businessA,
        from_branch_id: mainA,
        to_branch_id: shopA,
        created_by: alice.id,
      });
      expect(insert.error).not.toBeNull();
      const update = await aliceDb
        .from('stock_transfers')
        .update({ status: 'received' })
        .eq('id', transfer);
      expect(update.error).not.toBeNull();
      expect(await transferStatus(transfer)).toBe('in_transit');

      const del = await service.from('stock_transfers').delete().eq('id', transfer);
      expect(del.error).not.toBeNull();
      const call = await aliceDb.rpc('create_stock_transfer', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_from_branch_id: mainA,
        p_to_branch_id: shopA,
        p_note: null,
        p_items: [{ variantId: v, quantity: 1 }],
      });
      expect(call.error).not.toBeNull();
    });
  });

  describe('stocktakes', () => {
    const start = (
      options: { branch?: string; name?: string; category?: string | null; actor?: TestUser } = {},
    ) =>
      rpc('start_stocktake', {
        p_actor: (options.actor ?? alice).id,
        p_business_id: businessA,
        p_branch_id: options.branch ?? mainA,
        p_name: options.name ?? 'Monthly count',
        p_category_id: options.category ?? null,
      });
    const count = (take: string, variant: string, counted: number | null, actor = alice) =>
      rpc('record_stocktake_count', {
        p_actor: actor.id,
        p_business_id: businessA,
        p_stocktake_id: take,
        p_variant_id: variant,
        p_counted: counted,
      });
    const complete = (take: string, actor = alice) =>
      rpc('complete_stocktake', {
        p_actor: actor.id,
        p_business_id: businessA,
        p_stocktake_id: take,
      });
    const cancelTake = (take: string, actor = alice) =>
      rpc('cancel_stocktake', {
        p_actor: actor.id,
        p_business_id: businessA,
        p_stocktake_id: take,
      });
    const takeStatus = async (id: string) =>
      (
        (await service.from('stocktakes').select('status').eq('id', id).single()).data as {
          status: string;
        }
      ).status;

    // Stocktakes are per branch and one at a time, so every test uses its own
    // branch to stay independent.
    const freshBranch = async () =>
      (
        (
          await service
            .from('branches')
            .insert({
              business_id: businessA,
              name: `Count ${Math.random().toString(36).slice(2, 6)}`,
              code: `C${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
            })
            .select('id')
            .single()
        ).data as { id: string }
      ).id;

    it('lists every tracked, active item and ignores the rest', async () => {
      const branch = await freshBranch();
      const tracked = await newVariant({ category: categoryA });
      const untracked = await newVariant({ trackStock: false, category: categoryA });

      const { data, error } = await start({ branch, category: categoryA });
      expect(error).toBeNull();
      const lines = await service
        .from('stocktake_lines')
        .select('variant_id, counted_quantity, expected_quantity')
        .eq('stocktake_id', data as string);
      const ids = (lines.data as Array<{ variant_id: string }>).map((l) => l.variant_id);
      expect(ids).toContain(tracked);
      expect(ids).not.toContain(untracked);
      expect(
        (lines.data as Array<{ counted_quantity: number | null }>).every(
          (l) => l.counted_quantity === null,
        ),
      ).toBe(true);
    });

    it('allows one count at a time per branch, even when started together', async () => {
      const branch = await freshBranch();
      await newVariant();
      const results = await Promise.all(
        Array.from({ length: 4 }, (_, i) => start({ branch, name: `Count ${i}` })),
      );
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      expect(
        results
          .filter((r) => r.error)
          .every((r) => r.error?.code === 'RO003' || r.error?.code === '23505'),
      ).toBe(true);

      // Another branch is independent.
      expect((await start({ branch: await freshBranch(), name: 'Other' })).error).toBeNull();
    });

    it('refuses an empty count and invalid names', async () => {
      const empty = await freshBranch();
      const nothing = await service
        .from('categories')
        .insert({ business_id: businessA, name: `Empty ${Math.random()}` })
        .select('id')
        .single();
      const { error } = await start({
        branch: empty,
        category: (nothing.data as { id: string }).id,
      });
      expect(error?.code).toBe('RO003');
      expect(error?.message).toContain('nothing to count');
      expect((await start({ branch: empty, name: '   ' })).error?.code).toBe('RO004');
      expect((await start({ branch: empty, name: 'x'.repeat(81) })).error?.code).toBe('RO004');
      // The refused start left no half-created count behind.
      const left = await service
        .from('stocktakes')
        .select('id', { count: 'exact', head: true })
        .eq('branch_id', empty);
      expect(left.count).toBe(0);
    });

    it('remembers what was expected when an item was counted', async () => {
      const branch = await freshBranch();
      const v = await newVariant();
      await stock(v, 10, branch);
      const take = (await start({ branch })).data as string;

      const counted = await count(take, v, 8);
      expect(counted.data).toEqual({ expected: 10, variance: -2 });
      // Counting again later re-reads the system level.
      await stock(v, 5, branch);
      expect((await count(take, v, 8)).data).toEqual({ expected: 15, variance: -7 });
      // A count can be cleared.
      expect((await count(take, v, null)).data).toEqual({ expected: null, variance: null });
    });

    it('adjusts only the difference found, keeping movements made after the count', async () => {
      const branch = await freshBranch();
      const shortItem = await newVariant();
      const extraItem = await newVariant();
      const exactItem = await newVariant();
      const skipped = await newVariant();
      for (const v of [shortItem, extraItem, exactItem, skipped]) await stock(v, 10, branch);
      const take = (await start({ branch })).data as string;

      await count(take, shortItem, 8); // 2 missing
      await count(take, extraItem, 13); // 3 extra
      await count(take, exactItem, 10); // matches
      // Deliveries and breakages after the count are not undone by completing it.
      await stock(shortItem, 5, branch);
      await stock(extraItem, -1, branch);

      const { data, error } = await complete(take);
      expect(error).toBeNull();
      expect(data).toEqual({ adjusted: 2, unchanged: 1, uncounted: expect.any(Number) });

      expect(await level(shortItem, branch)).toBe(13); // 10 + 5 - 2
      expect(await level(extraItem, branch)).toBe(12); // 10 - 1 + 3
      expect(await level(exactItem, branch)).toBe(10);
      expect(await level(skipped, branch)).toBe(10); // never counted, never touched
      expect(await takeStatus(take)).toBe('completed');

      const moves = await service
        .from('stock_movements')
        .select('variant_id, reason, quantity_delta, source_type, source_id')
        .eq('source_id', take)
        .order('quantity_delta');
      expect(moves.data).toEqual([
        {
          variant_id: shortItem,
          reason: 'stocktake',
          quantity_delta: -2,
          source_type: 'stocktake',
          source_id: take,
        },
        {
          variant_id: extraItem,
          reason: 'stocktake',
          quantity_delta: 3,
          source_type: 'stocktake',
          source_id: take,
        },
      ]);
    });

    it('is all or nothing: a count that cannot be applied changes nothing', async () => {
      const branch = await freshBranch();
      const fine = await newVariant();
      const trouble = await newVariant();
      await stock(fine, 10, branch);
      await stock(trouble, 10, branch);
      const take = (await start({ branch })).data as string;

      await count(take, fine, 6); // -4: would apply
      await count(take, trouble, 0); // -10 expected...
      await stock(trouble, -5, branch); // ...but 5 were damaged since: only 5 left

      const { error } = await complete(take);
      expect(error?.code).toBe('RO003');
      expect(await level(fine, branch)).toBe(10); // rolled back with the rest
      expect(await level(trouble, branch)).toBe(5);
      expect(await takeStatus(take)).toBe('counting');

      // Fix the count and finish.
      await count(take, trouble, 0);
      expect((await complete(take)).error).toBeNull();
      expect(await level(trouble, branch)).toBe(0);
    });

    it('can only be completed once, even by two people at the same moment', async () => {
      const branch = await freshBranch();
      const v = await newVariant();
      await stock(v, 10, branch);
      const take = (await start({ branch })).data as string;
      await count(take, v, 7);

      const results = await Promise.all(Array.from({ length: 5 }, () => complete(take)));
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      expect(await level(v, branch)).toBe(7); // adjusted once, not five times
      expect((await complete(take)).error?.code).toBe('RO003');
      expect((await count(take, v, 3)).error?.code).toBe('RO003');
      expect((await cancelTake(take)).error?.code).toBe('RO003');
    });

    it('can be cancelled without changing any stock, then a new one can start', async () => {
      const branch = await freshBranch();
      const v = await newVariant();
      await stock(v, 10, branch);
      const take = (await start({ branch })).data as string;
      await count(take, v, 1);

      expect((await cancelTake(take)).error).toBeNull();
      expect(await level(v, branch)).toBe(10);
      expect(await takeStatus(take)).toBe('cancelled');
      expect((await complete(take)).error?.code).toBe('RO003');
      expect((await start({ branch, name: 'Second try' })).error).toBeNull();
    });

    it('validates counts and items', async () => {
      const branch = await freshBranch();
      const inCount = await newVariant();
      const outside = await newVariant({ trackStock: false });
      const take = (await start({ branch })).data as string;

      expect((await count(take, inCount, -1)).error?.code).toBe('RO004');
      expect((await count(take, inCount, 1.0005)).error?.code).toBe('RO004');
      expect((await count(take, outside, 1)).error?.code).toBe('RO002');
      expect((await count('00000000-0000-0000-0000-000000000000', inCount, 1)).error?.code).toBe(
        'RO002',
      );
      expect((await count(take, inCount, 2.5)).error).toBeNull();
    });

    it('needs permission and access to the branch, and is tenant scoped', async () => {
      const branch = await freshBranch();
      await newVariant();
      expect((await start({ branch, actor: cara })).error?.code).toBe('RO001');
      expect((await start({ branch, actor: bob })).error?.code).toBe('RO001');
      // Dan works in the second branch only.
      expect((await start({ branch, actor: dan })).error?.code).toBe('RO001');
      expect((await start({ branch: shopA, actor: dan, name: 'Shop count' })).error).toBeNull();

      const take = (await start({ branch })).data as string;
      const v = (
        (
          await service
            .from('stocktake_lines')
            .select('variant_id')
            .eq('stocktake_id', take)
            .limit(1)
        ).data as Array<{ variant_id: string }>
      )[0]!.variant_id;
      expect((await count(take, v, 1, cara)).error?.code).toBe('RO001');
      expect((await count(take, v, 1, dan)).error?.code).toBe('RO001');
      expect((await complete(take, cara)).error?.code).toBe('RO001');
      expect((await cancelTake(take, dan)).error?.code).toBe('RO001');
      const asBob = await rpc('complete_stocktake', {
        p_actor: bob.id,
        p_business_id: businessB,
        p_stocktake_id: take,
      });
      expect(asBob.error?.code).toBe('RO002');
      expect(await takeStatus(take)).toBe('counting');
    });

    it('is readable by people with branch access only, and never written from a browser', async () => {
      const branch = await freshBranch();
      await newVariant();
      const take = (await start({ branch })).data as string;

      expect((await caraDb.from('stocktakes').select('id').eq('id', take)).data).toHaveLength(1);
      expect(
        (await caraDb.from('stocktake_lines').select('variant_id').eq('stocktake_id', take)).data
          ?.length,
      ).toBeGreaterThan(0);
      expect((await bobDb.from('stocktakes').select('id').eq('id', take)).data).toEqual([]);
      expect(
        (await bobDb.from('stocktake_lines').select('variant_id').eq('stocktake_id', take)).data,
      ).toEqual([]);
      // Dan has only the second branch.
      expect((await danDb.from('stocktakes').select('id').eq('id', take)).data).toEqual([]);

      const aliceDb = clientFor(local, alice.token);
      const update = await aliceDb
        .from('stocktake_lines')
        .update({ counted_quantity: 999, expected_quantity: 0 })
        .eq('stocktake_id', take);
      expect(update.error).not.toBeNull();
      const del = await service.from('stocktakes').delete().eq('id', take);
      expect(del.error).not.toBeNull();
    });
  });
});
