import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  anonClient,
  clientFor,
  createBusinessFor,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

/**
 * Tenant isolation and access control at the DATABASE level.
 *
 * These tests talk to PostgREST directly with each user's real JWT - exactly
 * what a malicious browser could do - bypassing our API entirely. If any of
 * these fail, a business could read or alter another business's data.
 */
describe('row level security', () => {
  let local: LocalSupabase;
  let service: SupabaseClient;

  let alice: TestUser; // owner of A
  let bob: TestUser; // owner of B
  let cara: TestUser; // cashier in A, all branches
  let dan: TestUser; // cashier in A, restricted to second branch
  let outsider: TestUser; // belongs to no business

  let businessA: string;
  let businessB: string;
  let branchA1: string;
  let branchA2: string;
  let branchB1: string;
  let membershipCara: string;
  let aliceDb: SupabaseClient;
  let bobDb: SupabaseClient;
  let caraDb: SupabaseClient;
  let danDb: SupabaseClient;
  let outsiderDb: SupabaseClient;

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);

    [alice, bob, cara, dan, outsider] = await Promise.all([
      createTestUser(local, 'alice'),
      createTestUser(local, 'bob'),
      createTestUser(local, 'cara'),
      createTestUser(local, 'dan'),
      createTestUser(local, 'outsider'),
    ]);
    businessA = await createBusinessFor(local, alice, 'Alpha Traders');
    businessB = await createBusinessFor(local, bob, 'Bravo Foods');

    const branchesA = await service.from('branches').select('id').eq('business_id', businessA);
    branchA1 = (branchesA.data as Array<{ id: string }>)[0]!.id;
    const second = await service
      .from('branches')
      .insert({ business_id: businessA, name: 'Alpha Second', code: 'SEC' })
      .select('id')
      .single();
    branchA2 = (second.data as { id: string }).id;
    const branchesB = await service.from('branches').select('id').eq('business_id', businessB);
    branchB1 = (branchesB.data as Array<{ id: string }>)[0]!.id;

    // Staff for business A, created the same way the API does it.
    const cashierRole = await service
      .from('roles')
      .select('id')
      .eq('business_id', businessA)
      .eq('key', 'cashier')
      .single();
    const cashierRoleId = (cashierRole.data as { id: string }).id;

    const caraMembership = await service
      .from('memberships')
      .insert({
        business_id: businessA,
        user_id: cara.id,
        role_id: cashierRoleId,
        all_branches: true,
      })
      .select('id')
      .single();
    membershipCara = (caraMembership.data as { id: string }).id;

    const danMembership = await service
      .from('memberships')
      .insert({
        business_id: businessA,
        user_id: dan.id,
        role_id: cashierRoleId,
        all_branches: false,
      })
      .select('id')
      .single();
    await service.from('membership_branches').insert({
      membership_id: (danMembership.data as { id: string }).id,
      branch_id: branchA2,
      business_id: businessA,
    });

    aliceDb = clientFor(local, alice.token);
    bobDb = clientFor(local, bob.token);
    caraDb = clientFor(local, cara.token);
    danDb = clientFor(local, dan.token);
    outsiderDb = clientFor(local, outsider.token);
  });

  describe('tenant isolation', () => {
    it('lets each owner see only their own business', async () => {
      const a = await aliceDb.from('businesses').select('id');
      const b = await bobDb.from('businesses').select('id');
      expect(a.data).toEqual([{ id: businessA }]);
      expect(b.data).toEqual([{ id: businessB }]);
    });

    it('hides another business even when asked for it by id', async () => {
      const { data, error } = await aliceDb.from('businesses').select('*').eq('id', businessB);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it.each(['branches', 'roles', 'memberships', 'invitations', 'audit_log'])(
      'does not expose business B rows in %s to business A owner',
      async (table) => {
        const { data, error } = await aliceDb.from(table).select('*').eq('business_id', businessB);
        expect(error).toBeNull();
        expect(data).toEqual([]);
      },
    );

    it('does not expose role permissions of another business', async () => {
      const bobRoles = await service.from('roles').select('id').eq('business_id', businessB);
      const ids = (bobRoles.data as Array<{ id: string }>).map((r) => r.id);
      const { data } = await aliceDb.from('role_permissions').select('*').in('role_id', ids);
      expect(data).toEqual([]);
    });

    it('gives a user with no membership no tenant data at all', async () => {
      for (const table of ['businesses', 'branches', 'roles', 'memberships', 'audit_log']) {
        const { data } = await outsiderDb.from(table).select('*');
        expect(data, table).toEqual([]);
      }
    });

    it('only exposes profiles of people in businesses the caller may view employees of', async () => {
      const own = await aliceDb.from('profiles').select('id');
      const ids = (own.data as Array<{ id: string }>).map((p) => p.id);
      expect(ids).toContain(alice.id);
      expect(ids).toContain(cara.id);
      expect(ids).not.toContain(bob.id);
      expect(ids).not.toContain(outsider.id);
    });
  });

  describe('browsers cannot write', () => {
    it('rejects inserts into tenant tables', async () => {
      const { error } = await aliceDb
        .from('branches')
        .insert({ business_id: businessA, name: 'Sneaky', code: 'SNK' });
      expect(error).not.toBeNull();
    });

    it('rejects updates (the row stays unchanged)', async () => {
      await aliceDb.from('businesses').update({ name: 'Hijacked' }).eq('id', businessA);
      const { data } = await service.from('businesses').select('name').eq('id', businessA).single();
      expect((data as { name: string }).name).toBe('Alpha Traders');
    });

    it('rejects deletes (the row survives)', async () => {
      await aliceDb.from('branches').delete().eq('id', branchA1);
      const { data } = await service.from('branches').select('id').eq('id', branchA1);
      expect(data).toHaveLength(1);
    });

    it('stops a member promoting themselves', async () => {
      const ownerRole = await service
        .from('roles')
        .select('id')
        .eq('business_id', businessA)
        .eq('key', 'owner')
        .single();
      await caraDb
        .from('memberships')
        .update({ role_id: (ownerRole.data as { id: string }).id })
        .eq('id', membershipCara);
      const { data } = await service
        .from('memberships')
        .select('role_id')
        .eq('id', membershipCara)
        .single();
      expect((data as { role_id: string }).role_id).not.toBe((ownerRole.data as { id: string }).id);
    });

    it('does not let signed-in users call the privileged SQL functions', async () => {
      const create = await aliceDb.rpc('create_business', {
        p_actor: alice.id,
        p_name: 'Free Business',
        p_vat_number: null,
        p_branch_name: 'Branch',
        p_branch_code: 'FREE',
      });
      expect(create.error).not.toBeNull();

      const update = await aliceDb.rpc('update_membership', {
        p_actor: alice.id,
        p_business_id: businessA,
        p_membership_id: membershipCara,
        p_status: 'disabled',
      });
      expect(update.error).not.toBeNull();
    });

    it('does not let anonymous callers read or write anything', async () => {
      const anon = anonClient(local);
      const read = await anon.from('businesses').select('*');
      expect(read.data ?? []).toEqual([]);
      const write = await anon.from('businesses').insert({ name: 'Anon Co' });
      expect(write.error).not.toBeNull();
      const rpc = await anon.rpc('create_business', {
        p_actor: alice.id,
        p_name: 'Anon Co',
        p_vat_number: null,
        p_branch_name: 'B',
        p_branch_code: 'ANON',
      });
      expect(rpc.error).not.toBeNull();
    });

    it('keeps the private schema out of the public API', async () => {
      const { error } = await aliceDb
        .schema('private' as 'public')
        .from('anything')
        .select('*');
      expect(error).not.toBeNull();
    });
  });

  describe('role based visibility inside a business', () => {
    it('lets a cashier see their business and branches but not staff, invitations or audit log', async () => {
      const business = await caraDb.from('businesses').select('id');
      expect(business.data).toEqual([{ id: businessA }]);

      const branches = await caraDb.from('branches').select('id').order('code');
      expect((branches.data as Array<{ id: string }>).map((b) => b.id).sort()).toEqual(
        [branchA1, branchA2].sort(),
      );

      const members = await caraDb.from('memberships').select('user_id');
      expect(members.data).toEqual([{ user_id: cara.id }]);

      const profiles = await caraDb.from('profiles').select('id');
      expect(profiles.data).toEqual([{ id: cara.id }]);

      for (const table of ['invitations', 'audit_log']) {
        const { data } = await caraDb.from(table).select('*');
        expect(data, table).toEqual([]);
      }
    });

    it('limits a branch-restricted cashier to their assigned branch', async () => {
      const { data } = await danDb.from('branches').select('id');
      expect(data).toEqual([{ id: branchA2 }]);
    });

    it('lets the owner see staff, invitations and the audit log', async () => {
      const members = await aliceDb.from('memberships').select('user_id');
      expect((members.data as Array<{ user_id: string }>).map((m) => m.user_id).sort()).toEqual(
        [alice.id, cara.id, dan.id].sort(),
      );
      const audit = await aliceDb.from('audit_log').select('action');
      expect((audit.data as Array<{ action: string }>).map((a) => a.action)).toContain(
        'business.created',
      );
    });
  });

  describe('database integrity', () => {
    it('refuses to link a branch from another business to a membership', async () => {
      const { error } = await service.from('membership_branches').insert({
        membership_id: membershipCara,
        branch_id: branchB1,
        business_id: businessA,
      });
      expect(error?.code).toBe('23503');
    });

    it('refuses a role that belongs to another business', async () => {
      const bobRole = await service
        .from('roles')
        .select('id')
        .eq('business_id', businessB)
        .eq('key', 'owner')
        .single();
      const { error } = await service.from('memberships').insert({
        business_id: businessA,
        user_id: outsider.id,
        role_id: (bobRole.data as { id: string }).id,
      });
      expect(error?.code).toBe('23503');
    });

    it('keeps the audit log append-only, even for the service role', async () => {
      const update = await service
        .from('audit_log')
        .update({ action: 'tampered' })
        .eq('business_id', businessA);
      expect(update.error).not.toBeNull();

      const del = await service.from('audit_log').delete().eq('business_id', businessA);
      expect(del.error).not.toBeNull();

      const { data } = await service
        .from('audit_log')
        .select('action')
        .eq('business_id', businessA);
      expect((data as Array<{ action: string }>).map((a) => a.action)).not.toContain('tampered');
    });

    it('creates a profile automatically when a user signs up', async () => {
      const { data } = await service
        .from('profiles')
        .select('email')
        .eq('id', outsider.id)
        .single();
      expect((data as { email: string }).email).toBe(outsider.email);
    });
  });
});
