import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

interface CallOptions {
  token?: string;
  business?: string;
  body?: unknown;
}

describe('HTTP API', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let service: SupabaseClient;

  let alice: TestUser; // owner of A
  let bob: TestUser; // owner of B
  let businessA: string;
  let businessB: string;
  let branchA1: string;
  let branchB1: string;
  let roles: Record<string, string>; // role ids of business A by key

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    o: CallOptions = {},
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
    const text = response.body;
    return {
      status: response.statusCode,
      text,
      json: (text ? JSON.parse(text) : undefined) as any,
    };
  }

  /** Invites `user` into A and has them accept; returns their membership id. */
  async function joinBusinessA(user: TestUser, role: string, extra: Record<string, unknown> = {}) {
    const invite = await call('POST', '/v1/invitations', {
      token: alice.token,
      business: businessA,
      body: { email: user.email, roleId: roles[role], allBranches: true, ...extra },
    });
    expect(invite.status).toBe(201);
    const accept = await call('POST', '/v1/invitations/accept', {
      token: user.token,
      body: { token: invite.json.token },
    });
    expect(accept.status).toBe(200);
    const members = await call('GET', '/v1/employees', { token: alice.token, business: businessA });
    return members.json.find((m: any) => m.userId === user.id).id as string;
  }

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    app = await buildTestApp(local);

    [alice, bob] = await Promise.all([
      createTestUser(local, 'alice'),
      createTestUser(local, 'bob'),
    ]);

    const a = await call('POST', '/v1/businesses', {
      token: alice.token,
      body: {
        name: 'Alpha Traders',
        vatNumber: '4123456789',
        branchName: 'Alpha Main',
        branchCode: 'main',
      },
    });
    const b = await call('POST', '/v1/businesses', {
      token: bob.token,
      body: { name: 'Bravo Foods', branchName: 'Bravo Main', branchCode: 'BRV' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;

    const branchesA = await call('GET', '/v1/branches', {
      token: alice.token,
      business: businessA,
    });
    branchA1 = branchesA.json[0].id;
    const branchesB = await call('GET', '/v1/branches', { token: bob.token, business: businessB });
    branchB1 = branchesB.json[0].id;

    const roleList = await call('GET', '/v1/roles', { token: alice.token, business: businessA });
    roles = Object.fromEntries(roleList.json.map((r: any) => [r.key, r.id]));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('authentication', () => {
    it('rejects requests without a token', async () => {
      const res = await call('GET', '/v1/me');
      expect(res.status).toBe(401);
      expect(res.json.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects malformed and invalid tokens', async () => {
      const malformed = await app.inject({
        method: 'GET',
        url: '/v1/me',
        headers: { authorization: 'Token abc' },
      });
      expect(malformed.statusCode).toBe(401);
      const garbage = await call('GET', '/v1/me', { token: 'not.a.jwt' });
      expect(garbage.status).toBe(401);
    });

    it('returns the profile and an empty membership list for a new user', async () => {
      const newcomer = await createTestUser(local, 'newcomer');
      const res = await call('GET', '/v1/me', { token: newcomer.token });
      expect(res.status).toBe(200);
      expect(res.json.user).toMatchObject({ id: newcomer.id, email: newcomer.email });
      expect(res.json.memberships).toEqual([]);
    });

    it('keeps /health public', async () => {
      const res = await call('GET', '/health');
      expect(res.status).toBe(200);
    });
  });

  describe('business creation', () => {
    it('validates input and rejects unknown fields', async () => {
      const creator = await createTestUser(local, 'validator');
      const bad = [
        {},
        { name: 'X', branchName: 'Main', branchCode: 'MAIN' },
        { name: 'Valid Name', branchName: 'Main', branchCode: 'bad code!' },
        { name: 'Valid Name', branchName: 'Main', branchCode: 'MAIN', businessId: businessA },
      ];
      for (const body of bad) {
        const res = await call('POST', '/v1/businesses', { token: creator.token, body });
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.json.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('makes the creator an owner with every permission and records an audit entry', async () => {
      const me = await call('GET', '/v1/me', { token: alice.token });
      const membership = me.json.memberships.find((m: any) => m.businessId === businessA);
      expect(membership.role.key).toBe('owner');
      expect(membership.allBranches).toBe(true);
      expect(membership.permissions).toContain('employees.manage');
      expect(membership.permissions).toContain('audit.view');

      const audit = await service
        .from('audit_log')
        .select('action, actor_user_id')
        .eq('business_id', businessA)
        .eq('action', 'business.created');
      expect(audit.data).toEqual([{ action: 'business.created', actor_user_id: alice.id }]);
    });

    it('normalises the first branch code', async () => {
      expect(
        (await call('GET', '/v1/branches', { token: alice.token, business: businessA })).json[0]
          .code,
      ).toBe('MAIN');
    });
  });

  describe('tenant guard', () => {
    it('requires a well-formed X-Business-Id header', async () => {
      const missing = await call('GET', '/v1/business', { token: alice.token });
      expect(missing.status).toBe(400);
      const malformed = await call('GET', '/v1/business', { token: alice.token, business: 'abc' });
      expect(malformed.status).toBe(400);
    });

    it('answers "not a member" and "no such business" identically', async () => {
      const notMember = await call('GET', '/v1/business', {
        token: bob.token,
        business: businessA,
      });
      const unknown = await call('GET', '/v1/business', {
        token: bob.token,
        business: '00000000-0000-4000-8000-000000000000',
      });
      expect(notMember.status).toBe(403);
      expect(unknown.status).toBe(403);
      expect(notMember.json).toEqual(unknown.json);
    });

    it('serves each owner only their own business', async () => {
      const a = await call('GET', '/v1/business', { token: alice.token, business: businessA });
      const b = await call('GET', '/v1/business', { token: bob.token, business: businessB });
      expect(a.json).toMatchObject({
        id: businessA,
        name: 'Alpha Traders',
        vatNumber: '4123456789',
      });
      expect(b.json).toMatchObject({ id: businessB, name: 'Bravo Foods', currencyCode: 'ZAR' });
    });

    it.each([
      ['GET', '/v1/branches'],
      ['GET', '/v1/employees'],
      ['GET', '/v1/roles'],
      ['GET', '/v1/invitations'],
    ] as const)('blocks %s %s across tenants', async (method, url) => {
      const res = await call(method, url, { token: bob.token, business: businessA });
      expect(res.status).toBe(403);
    });

    it("cannot reach another business's records by id, even with a valid own header", async () => {
      const patchBranch = await call('PATCH', `/v1/branches/${branchA1}`, {
        token: bob.token,
        business: businessB,
        body: { name: 'Hijacked' },
      });
      expect(patchBranch.status).toBe(404);

      const members = await call('GET', '/v1/employees', {
        token: alice.token,
        business: businessA,
      });
      const aliceMembership = members.json[0].id;
      const patchMember = await call('PATCH', `/v1/employees/${aliceMembership}`, {
        token: bob.token,
        business: businessB,
        body: { status: 'disabled' },
      });
      expect(patchMember.status).toBe(404);

      const untouched = await service.from('branches').select('name').eq('id', branchA1).single();
      expect((untouched.data as { name: string }).name).toBe('Alpha Main');
    });

    it('ignores ownership claims smuggled into request bodies', async () => {
      const res = await call('PATCH', '/v1/business', {
        token: bob.token,
        business: businessB,
        body: { name: 'Bravo Foods', businessId: businessA },
      });
      expect(res.status).toBe(400); // strict schema rejects the unknown field
      const a = await service.from('businesses').select('name').eq('id', businessA).single();
      expect((a.data as { name: string }).name).toBe('Alpha Traders');
    });
  });

  describe('branches', () => {
    it('creates, lists and updates branches', async () => {
      const created = await call('POST', '/v1/branches', {
        token: alice.token,
        business: businessA,
        body: { name: 'Alpha Second', code: 'sec', address: '1 Main Rd', phone: '0110000000' },
      });
      expect(created.status).toBe(201);
      expect(created.json).toMatchObject({ code: 'SEC', isActive: true });

      const updated = await call('PATCH', `/v1/branches/${created.json.id}`, {
        token: alice.token,
        business: businessA,
        body: { name: 'Alpha Second (renamed)', phone: null },
      });
      expect(updated.json).toMatchObject({ name: 'Alpha Second (renamed)', phone: null });

      const list = await call('GET', '/v1/branches', { token: alice.token, business: businessA });
      expect(list.json.map((b: any) => b.code).sort()).toEqual(['MAIN', 'SEC']);
    });

    it('rejects duplicate codes within a business but allows the same code elsewhere', async () => {
      const dup = await call('POST', '/v1/branches', {
        token: alice.token,
        business: businessA,
        body: { name: 'Dup', code: 'MAIN' },
      });
      expect(dup.status).toBe(409);

      const otherTenant = await call('POST', '/v1/branches', {
        token: bob.token,
        business: businessB,
        body: { name: 'Same code elsewhere', code: 'MAIN' },
      });
      expect(otherTenant.status).toBe(201);
    });

    it('never lets a business lose its last active branch', async () => {
      const res = await call('PATCH', `/v1/branches/${branchB1}`, {
        token: bob.token,
        business: businessB,
        body: { isActive: true },
      });
      expect(res.status).toBe(200);

      const others = await call('GET', '/v1/branches', { token: bob.token, business: businessB });
      for (const branch of others.json.filter((b: any) => b.id !== branchB1)) {
        await call('PATCH', `/v1/branches/${branch.id}`, {
          token: bob.token,
          business: businessB,
          body: { isActive: false },
        });
      }
      const last = await call('PATCH', `/v1/branches/${branchB1}`, {
        token: bob.token,
        business: businessB,
        body: { isActive: false },
      });
      expect(last.status).toBe(409);
    });

    it('returns 404 for unknown branches and 400 for malformed ids', async () => {
      const unknown = await call('PATCH', '/v1/branches/00000000-0000-4000-8000-000000000000', {
        token: alice.token,
        business: businessA,
        body: { name: 'Nope' },
      });
      expect(unknown.status).toBe(404);
      const malformed = await call('PATCH', '/v1/branches/not-a-uuid', {
        token: alice.token,
        business: businessA,
        body: { name: 'Nope' },
      });
      expect(malformed.status).toBe(400);
    });
  });

  describe('invitations and employees', () => {
    it('stores only a hash of the invitation token and never lists it', async () => {
      const guest = await createTestUser(local, 'guest');
      const invite = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: { email: guest.email.toUpperCase(), roleId: roles.cashier, allBranches: true },
      });
      expect(invite.status).toBe(201);
      expect(invite.json.token.length).toBeGreaterThanOrEqual(40);

      const row = await service
        .from('invitations')
        .select('token_hash, email')
        .eq('id', invite.json.id)
        .single();
      const stored = row.data as { token_hash: string; email: string };
      expect(stored.token_hash).toBe(createHash('sha256').update(invite.json.token).digest('hex'));
      expect(stored.token_hash).not.toBe(invite.json.token);
      expect(stored.email).toBe(guest.email.toLowerCase());

      const list = await call('GET', '/v1/invitations', {
        token: alice.token,
        business: businessA,
      });
      expect(list.text).not.toContain(invite.json.token);
      expect(list.text).not.toContain('token_hash');
      expect(list.json.some((i: any) => i.email === guest.email.toLowerCase())).toBe(true);
    });

    it('lets a cashier in with the right permissions and nothing more', async () => {
      const cara = await createTestUser(local, 'cara');
      await joinBusinessA(cara, 'cashier');

      const me = await call('GET', '/v1/me', { token: cara.token });
      expect(me.json.memberships[0].role.key).toBe('cashier');

      const branches = await call('GET', '/v1/branches', {
        token: cara.token,
        business: businessA,
      });
      expect(branches.status).toBe(200);
      for (const [method, url] of [
        ['POST', '/v1/branches'],
        ['GET', '/v1/employees'],
        ['GET', '/v1/invitations'],
        ['POST', '/v1/invitations'],
      ] as const) {
        const res = await call(method, url, {
          token: cara.token,
          business: businessA,
          body: { name: 'X', code: 'XX' },
        });
        expect(res.status, `${method} ${url}`).toBe(403);
      }
      const patch = await call('PATCH', '/v1/business', {
        token: cara.token,
        business: businessA,
        body: { name: 'Cara Co' },
      });
      expect(patch.status).toBe(403);
    });

    it('rejects every kind of invalid invitation with one generic answer', async () => {
      const wrongUser = await createTestUser(local, 'wronguser');
      const invitee = await createTestUser(local, 'invitee');
      const expiredUser = await createTestUser(local, 'expired');
      const revokedUser = await createTestUser(local, 'revoked');

      const invite = (email: string) =>
        call('POST', '/v1/invitations', {
          token: alice.token,
          business: businessA,
          body: { email, roleId: roles.cashier, allBranches: true },
        });

      // Right token, wrong signed-in user.
      const first = await invite(invitee.email);
      const stolen = await call('POST', '/v1/invitations/accept', {
        token: wrongUser.token,
        body: { token: first.json.token },
      });
      expect(stolen.status).toBe(404);

      // Redeemed once, cannot be reused.
      const ok = await call('POST', '/v1/invitations/accept', {
        token: invitee.token,
        body: { token: first.json.token },
      });
      expect(ok.status).toBe(200);
      const reuse = await call('POST', '/v1/invitations/accept', {
        token: invitee.token,
        body: { token: first.json.token },
      });
      expect(reuse.status).toBe(404);

      // Expired.
      const old = await invite(expiredUser.email);
      await service
        .from('invitations')
        .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
        .eq('id', old.json.id);
      const expired = await call('POST', '/v1/invitations/accept', {
        token: expiredUser.token,
        body: { token: old.json.token },
      });
      expect(expired.status).toBe(404);

      // Revoked, and revoking twice is a 404.
      const cancelled = await invite(revokedUser.email);
      const revoke = await call('DELETE', `/v1/invitations/${cancelled.json.id}`, {
        token: alice.token,
        business: businessA,
      });
      expect(revoke.status).toBe(204);
      expect(
        (
          await call('DELETE', `/v1/invitations/${cancelled.json.id}`, {
            token: alice.token,
            business: businessA,
          })
        ).status,
      ).toBe(404);
      const afterRevoke = await call('POST', '/v1/invitations/accept', {
        token: revokedUser.token,
        body: { token: cancelled.json.token },
      });
      expect(afterRevoke.status).toBe(404);

      // Same message for all of them, and a made-up token.
      const made = await call('POST', '/v1/invitations/accept', {
        token: wrongUser.token,
        body: { token: 'x'.repeat(43) },
      });
      expect(made.json).toEqual(stolen.json);
      expect(expired.json).toEqual(stolen.json);
    });

    it('refuses to invite someone who already belongs, and replaces earlier pending invites', async () => {
      const member = await createTestUser(local, 'member');
      await joinBusinessA(member, 'cashier');
      const again = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: { email: member.email, roleId: roles.cashier, allBranches: true },
      });
      expect(again.status).toBe(409);

      const pending = await createTestUser(local, 'pending');
      const one = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: { email: pending.email, roleId: roles.cashier, allBranches: true },
      });
      const two = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: { email: pending.email, roleId: roles.manager, allBranches: true },
      });
      expect(two.status).toBe(201);
      const stale = await call('POST', '/v1/invitations/accept', {
        token: pending.token,
        body: { token: one.json.token },
      });
      expect(stale.status).toBe(404);
    });

    it('rejects roles and branches that belong to other businesses', async () => {
      const target = await createTestUser(local, 'crossrole');
      const foreignRole = await call('GET', '/v1/roles', { token: bob.token, business: businessB });
      const roleB = foreignRole.json.find((r: any) => r.key === 'owner').id;

      const badRole = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: { email: target.email, roleId: roleB, allBranches: true },
      });
      expect(badRole.status).toBe(404);

      const badBranch = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: {
          email: target.email,
          roleId: roles.cashier,
          allBranches: false,
          branchIds: [branchB1],
        },
      });
      expect(badBranch.status).toBe(400);

      const noBranch = await call('POST', '/v1/invitations', {
        token: alice.token,
        business: businessA,
        body: { email: target.email, roleId: roles.cashier, allBranches: false, branchIds: [] },
      });
      expect(noBranch.status).toBe(400);
    });

    it('restricts a cashier to the branches they were invited to', async () => {
      const dan = await createTestUser(local, 'dan');
      await joinBusinessA(dan, 'cashier', { allBranches: false, branchIds: [branchA1] });
      const branches = await call('GET', '/v1/branches', { token: dan.token, business: businessA });
      expect(branches.json.map((b: any) => b.id)).toEqual([branchA1]);
    });

    it('can disable and re-enable a member, cutting off access immediately', async () => {
      const eve = await createTestUser(local, 'eve');
      const membershipId = await joinBusinessA(eve, 'cashier');

      const disable = await call('PATCH', `/v1/employees/${membershipId}`, {
        token: alice.token,
        business: businessA,
        body: { status: 'disabled' },
      });
      expect(disable.status).toBe(204);
      expect((await call('GET', '/v1/me', { token: eve.token })).json.memberships).toEqual([]);
      expect(
        (await call('GET', '/v1/branches', { token: eve.token, business: businessA })).status,
      ).toBe(403);

      await call('PATCH', `/v1/employees/${membershipId}`, {
        token: alice.token,
        business: businessA,
        body: { status: 'active' },
      });
      expect(
        (await call('GET', '/v1/branches', { token: eve.token, business: businessA })).status,
      ).toBe(200);
    });
  });

  describe('ownership rules', () => {
    it('stops people changing their own role or status', async () => {
      const members = await call('GET', '/v1/employees', {
        token: alice.token,
        business: businessA,
      });
      const own = members.json.find((m: any) => m.userId === alice.id);
      const res = await call('PATCH', `/v1/employees/${own.id}`, {
        token: alice.token,
        business: businessA,
        body: { roleId: roles.cashier },
      });
      expect(res.status).toBe(403);
    });

    it('keeps managers away from ownership', async () => {
      const mgr = await createTestUser(local, 'mgr');
      await joinBusinessA(mgr, 'manager');

      const people = await call('GET', '/v1/employees', { token: mgr.token, business: businessA });
      expect(people.status).toBe(200);
      const ownerMembership = people.json.find((m: any) => m.userId === alice.id);

      const inviteOwner = await call('POST', '/v1/invitations', {
        token: mgr.token,
        business: businessA,
        body: { email: 'someone@example.test', roleId: roles.owner, allBranches: true },
      });
      expect(inviteOwner.status).toBe(403);

      const demoteOwner = await call('PATCH', `/v1/employees/${ownerMembership.id}`, {
        token: mgr.token,
        business: businessA,
        body: { roleId: roles.cashier },
      });
      expect(demoteOwner.status).toBe(403);
      const disableOwner = await call('PATCH', `/v1/employees/${ownerMembership.id}`, {
        token: mgr.token,
        business: businessA,
        body: { status: 'disabled' },
      });
      expect(disableOwner.status).toBe(403);

      const inviteCashier = await call('POST', '/v1/invitations', {
        token: mgr.token,
        business: businessA,
        body: { email: 'new.cashier@example.test', roleId: roles.cashier, allBranches: true },
      });
      expect(inviteCashier.status).toBe(201);

      const branch = await call('POST', '/v1/branches', {
        token: mgr.token,
        business: businessA,
        body: { name: 'Nope', code: 'NOPE' },
      });
      expect(branch.status).toBe(403);
    });

    it('lets an owner hand over ownership, always leaving an owner behind', async () => {
      const successor = await createTestUser(local, 'successor');
      const membershipId = await joinBusinessA(successor, 'manager');

      const promote = await call('PATCH', `/v1/employees/${membershipId}`, {
        token: alice.token,
        business: businessA,
        body: { roleId: roles.owner },
      });
      expect(promote.status).toBe(204);

      const members = await call('GET', '/v1/employees', {
        token: successor.token,
        business: businessA,
      });
      const aliceMembership = members.json.find((m: any) => m.userId === alice.id);

      // The new owner cannot remove themselves...
      const selfDemote = await call('PATCH', `/v1/employees/${membershipId}`, {
        token: successor.token,
        business: businessA,
        body: { status: 'disabled' },
      });
      expect(selfDemote.status).toBe(403);

      // ...but can demote the other owner, because they remain an owner.
      const demoteAlice = await call('PATCH', `/v1/employees/${aliceMembership.id}`, {
        token: successor.token,
        business: businessA,
        body: { roleId: roles.manager },
      });
      expect(demoteAlice.status).toBe(204);

      // Alice is now a manager and can no longer touch the owner.
      const striking = await call('PATCH', `/v1/employees/${membershipId}`, {
        token: alice.token,
        business: businessA,
        body: { status: 'disabled' },
      });
      expect(striking.status).toBe(403);

      const owners = await service
        .from('memberships')
        .select('id')
        .eq('business_id', businessA)
        .eq('role_id', roles.owner)
        .eq('status', 'active');
      expect(owners.data).toHaveLength(1);

      // Restore for later tests.
      await call('PATCH', `/v1/employees/${aliceMembership.id}`, {
        token: successor.token,
        business: businessA,
        body: { roleId: roles.owner },
      });
    });

    it('reports role permissions', async () => {
      const res = await call('GET', '/v1/roles', { token: alice.token, business: businessA });
      const cashier = res.json.find((r: any) => r.key === 'cashier');
      expect(cashier.permissions).toEqual([
        'branches.view',
        'business.view',
        'customers.create',
        'customers.view',
        'inventory.view',
        'loyalty.view',
        'products.view',
        'registers.view',
        'sales.create',
        'sales.view',
        'shifts.operate',
      ]);
      expect(res.json.map((r: any) => r.key).sort()).toEqual(['cashier', 'manager', 'owner']);
    });
  });

  describe('branch scoping of managers', () => {
    it('stops a branch-restricted manager granting access beyond their own branches', async () => {
      const second = await call('POST', '/v1/branches', {
        token: alice.token,
        business: businessA,
        body: { name: 'Restricted Second', code: 'RS2' },
      });
      expect(second.status).toBe(201);

      const restricted = await createTestUser(local, 'restricted');
      await joinBusinessA(restricted, 'manager', { allBranches: false, branchIds: [branchA1] });
      const grantee = await createTestUser(local, 'grantee');

      const invite = (extra: Record<string, unknown>) =>
        call('POST', '/v1/invitations', {
          token: restricted.token,
          business: businessA,
          body: { email: grantee.email, roleId: roles.cashier, ...extra },
        });

      // Cannot hand out "all branches", a branch they lack, or a mix including one.
      expect((await invite({ allBranches: true })).status).toBe(403);
      expect((await invite({ allBranches: false, branchIds: [second.json.id] })).status).toBe(403);
      expect(
        (await invite({ allBranches: false, branchIds: [branchA1, second.json.id] })).status,
      ).toBe(403);
      // Can hand out exactly what they hold.
      expect((await invite({ allBranches: false, branchIds: [branchA1] })).status).toBe(201);

      // The same rule applies when editing an existing employee.
      const colleague = await createTestUser(local, 'colleague');
      const colleagueMembership = await joinBusinessA(colleague, 'cashier');
      const edit = (body: Record<string, unknown>, token = restricted.token) =>
        call('PATCH', `/v1/employees/${colleagueMembership}`, { token, business: businessA, body });

      expect((await edit({ allBranches: true })).status).toBe(403);
      expect((await edit({ allBranches: false, branchIds: [second.json.id] })).status).toBe(403);
      expect((await edit({ allBranches: false, branchIds: [branchA1] })).status).toBe(204);

      // An owner (access to every branch) is not restricted.
      expect((await edit({ allBranches: true }, alice.token)).status).toBe(204);
    });
  });

  describe('audit trail', () => {
    it('records who did what, without secrets', async () => {
      const { data } = await service
        .from('audit_log')
        .select('action, metadata')
        .eq('business_id', businessA);
      const actions = new Set((data as Array<{ action: string }>).map((a) => a.action));
      for (const expected of [
        'business.created',
        'branch.created',
        'branch.updated',
        'invitation.created',
        'invitation.accepted',
        'invitation.revoked',
        'membership.updated',
      ]) {
        expect(actions.has(expected), expected).toBe(true);
      }
      const blob = JSON.stringify(data);
      expect(blob).not.toMatch(/token/i);
    });
  });

  describe('rate limiting', () => {
    it('throttles business creation per client', async () => {
      const limited = await buildTestApp(local, { rateLimit: true });
      const user = await createTestUser(local, 'spammer');
      const statuses: number[] = [];
      for (let i = 0; i < 12; i += 1) {
        const res = await limited.inject({
          method: 'POST',
          url: '/v1/businesses',
          headers: { authorization: `Bearer ${user.token}` },
          payload: {},
        });
        statuses.push(res.statusCode);
      }
      expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
      expect(statuses.slice(10)).toEqual([429, 429]);
      await limited.close();
    });
  });
});
