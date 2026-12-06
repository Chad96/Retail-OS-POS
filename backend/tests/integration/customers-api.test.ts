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

/** Phase 7a: optional customers, privacy, and the customer on a sale. */
describe('customers', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let owner: TestUser;
  let manager: TestUser;
  let cashier: TestUser;
  let rival: TestUser;
  let businessA: string;
  let businessB: string;
  let mainA: string;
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
  const asRival = as(
    () => rival,
    () => businessB,
  );
  const unique = (prefix: string) => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;

  /** A phone number no other test uses. */
  const phone = () => `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

  async function makeVariant() {
    const res = await asOwner('POST', '/v1/products', {
      name: unique('Item'),
      taxCategoryId: taxStandard,
      sku: unique('S').toUpperCase(),
      sellingPriceCents: 5000,
      costPriceCents: 2000,
      trackStock: true,
    });
    expect(res.status, res.text).toBe(201);
    await asOwner('POST', '/v1/stock/adjustments', {
      branchId: mainA,
      variantId: res.json.variantId,
      quantity: 20,
      reason: 'stock_in',
    });
    return res.json.variantId as string;
  }

  const sell = (who: As, variantId: string, extra: Record<string, unknown> = {}) =>
    who('POST', '/v1/sales', {
      branchId: mainA,
      idempotencyKey: unique('key')
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .padEnd(10, '0'),
      items: [{ variantId, quantity: 2 }],
      payments: [{ method: 'cash', tenderedCents: 10000 }],
      ...extra,
    });

  async function join(user: TestUser, role: string) {
    const invite = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: { email: user.email, roleId: roles[role], allBranches: true, branchIds: [] },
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
    [owner, manager, cashier, rival] = await Promise.all([
      createTestUser(local, 'cu-owner'),
      createTestUser(local, 'cu-manager'),
      createTestUser(local, 'cu-cashier'),
      createTestUser(local, 'cu-rival'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'Customers Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'Customers Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    mainA = (await asOwner('GET', '/v1/branches')).json[0].id;
    roles = Object.fromEntries(
      (await asOwner('GET', '/v1/roles')).json.map((r: any) => [r.key, r.id]),
    );
    await join(manager, 'manager');
    await join(cashier, 'cashier');
    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('adding and finding customers', () => {
    it('needs only a name, and normalises a phone number', async () => {
      const res = await asCashier('POST', '/v1/customers', { name: 'Walk-in Wendy' });
      expect(res.status, res.text).toBe(201);
      expect(res.json).toMatchObject({ name: 'Walk-in Wendy', phone: null, isActive: true });
      expect(res.json.marketingConsent).toBe(false);

      const withPhone = await asCashier('POST', '/v1/customers', {
        name: 'Thandi',
        phone: '(082) 555-0142',
      });
      expect(withPhone.status, withPhone.text).toBe(201);
      expect(withPhone.json.phone).toBe('0825550142');
      const plus = await asOwner('POST', '/v1/customers', {
        name: 'Intl',
        phone: '+27 82 555 0143',
      });
      expect(plus.json.phone).toBe('+27825550143');
    });

    it('refuses a duplicate phone number, however it is typed, and a bad one', async () => {
      const p = phone();
      expect((await asOwner('POST', '/v1/customers', { name: 'One', phone: p })).status).toBe(201);
      const dup = await asOwner('POST', '/v1/customers', {
        name: 'Two',
        phone: `${p.slice(0, 3)} ${p.slice(3)}`,
      });
      expect(dup.status).toBe(409);
      expect(dup.json.error.message).toMatch(/phone number/);
      const bad = await asOwner('POST', '/v1/customers', { name: 'Bad', phone: '12' });
      expect(bad.status).toBe(400);
    });

    it('finds customers by name or by part of a phone number', async () => {
      const p = phone();
      await asOwner('POST', '/v1/customers', { name: 'Zandile Findme', phone: p });
      const byName = await asCashier('GET', '/v1/customers?query=findme');
      expect(byName.json.items.map((c: any) => c.name)).toContain('Zandile Findme');
      const byPhone = await asCashier('GET', `/v1/customers?query=${p.slice(2, 8)}`);
      expect(byPhone.json.items.map((c: any) => c.name)).toContain('Zandile Findme');
      // A search with LIKE characters is matched literally.
      const wild = await asCashier('GET', '/v1/customers?query=%25');
      expect(wild.json.items).toHaveLength(0);
    });

    it('rejects totals, ids and unknown fields', async () => {
      for (const extra of [{ businessId: businessB }, { loyaltyPoints: 500 }, { id: 'x' }]) {
        const res = await asOwner('POST', '/v1/customers', { name: 'Strict', ...extra });
        expect(res.status).toBe(400);
      }
    });
  });

  describe('privacy', () => {
    it('keeps contact details and notes from cashiers, through the API and the database', async () => {
      const made = await asManager('POST', '/v1/customers', {
        name: 'Private Pieter',
        email: 'pieter@example.com',
        vatNumber: '4123456789',
        address: '1 Long Street, Cape Town',
        notes: 'Allergic to nuts',
      });
      expect(made.status, made.text).toBe(201);
      expect(made.json).toMatchObject({ email: 'pieter@example.com', notes: 'Allergic to nuts' });
      const id = made.json.id as string;

      const seenByCashier = await asCashier('GET', `/v1/customers/${id}`);
      expect(seenByCashier.status).toBe(200);
      expect(seenByCashier.json).toMatchObject({
        name: 'Private Pieter',
        email: null,
        vatNumber: null,
        address: null,
        notes: null,
        summary: null,
      });
      expect(seenByCashier.text).not.toContain('pieter@example.com');
      expect(seenByCashier.text).not.toContain('nuts');

      // The database itself refuses a cashier the details table.
      const direct = await clientFor(local, cashier.token)
        .from('customer_details')
        .select('*')
        .eq('customer_id', id);
      expect(direct.data ?? []).toHaveLength(0);
      const managerDirect = await clientFor(local, manager.token)
        .from('customer_details')
        .select('*')
        .eq('customer_id', id);
      expect(managerDirect.data).toHaveLength(1);
    });

    it('lets a cashier add a customer but not record private details or manage them', async () => {
      const withDetails = await asCashier('POST', '/v1/customers', {
        name: 'Cashier Added',
        email: 'x@example.com',
      });
      expect(withDetails.status).toBe(403);
      const created = await asCashier('POST', '/v1/customers', { name: 'Cashier Added' });
      expect(created.status).toBe(201);
      const id = created.json.id;
      expect(
        (await asCashier('PUT', `/v1/customers/${id}`, { version: 1, name: 'Renamed' })).status,
      ).toBe(403);
      expect((await asCashier('POST', `/v1/customers/${id}/anonymise`)).status).toBe(403);
      expect((await asCashier('GET', `/v1/customers/${id}/purchases`)).status).toBe(403);
    });

    it('never lets browsers write, and hides another business', async () => {
      const made = await asOwner('POST', '/v1/customers', { name: 'Tenant A' });
      const id = made.json.id as string;
      const write = await clientFor(local, owner.token)
        .from('customers')
        .update({ name: 'Hacked' })
        .eq('id', id);
      expect(write.error).not.toBeNull();
      expect((await asRival('GET', `/v1/customers/${id}`)).status).toBe(404);
      const list = await asRival('GET', '/v1/customers?status=all&pageSize=100');
      expect(list.json.items.map((c: any) => c.id)).not.toContain(id);
      expect(
        (await asRival('PUT', `/v1/customers/${id}`, { version: 1, name: 'Nope' })).status,
      ).toBe(404);
    });

    it('records marketing consent as a choice with a time, off by default', async () => {
      const off = await asOwner('POST', '/v1/customers', { name: unique('Consent') });
      expect(off.json).toMatchObject({ marketingConsent: false, marketingConsentAt: null });
      const on = await asCashier('POST', '/v1/customers', {
        name: unique('Consent'),
        marketingConsent: true,
      });
      expect(on.status).toBe(201);
      const view = await asOwner('GET', `/v1/customers/${on.json.id}`);
      expect(view.json.marketingConsent).toBe(true);
      expect(view.json.marketingConsentAt).toEqual(expect.any(String));
      const withdrawn = await asOwner('PUT', `/v1/customers/${on.json.id}`, {
        version: view.json.version,
        marketingConsent: false,
      });
      expect(withdrawn.json).toMatchObject({ marketingConsent: false, marketingConsentAt: null });
    });
  });

  describe('editing', () => {
    it('edits with a version, so two people cannot overwrite each other', async () => {
      const made = await asOwner('POST', '/v1/customers', { name: 'Version Vusi' });
      const { id, version } = made.json;
      const first = await asManager('PUT', `/v1/customers/${id}`, {
        version,
        name: 'Version Vusi M',
        notes: 'Prefers morning deliveries',
      });
      expect(first.status, first.text).toBe(200);
      expect(first.json.version).toBe(version + 1);
      expect(first.json.notes).toBe('Prefers morning deliveries');
      const stale = await asOwner('PUT', `/v1/customers/${id}`, { version, name: 'Stale' });
      expect(stale.status).toBe(409);
      expect((await asOwner('GET', `/v1/customers/${id}`)).json.name).toBe('Version Vusi M');
    });

    it('archives and restores, and an archived customer cannot be put on a sale', async () => {
      const made = await asOwner('POST', '/v1/customers', { name: unique('Archive') });
      const v = await makeVariant();
      const archived = await asOwner('PUT', `/v1/customers/${made.json.id}`, {
        version: made.json.version,
        isActive: false,
      });
      expect(archived.json.isActive).toBe(false);
      const active = await asOwner('GET', '/v1/customers');
      expect(active.json.items.map((c: any) => c.id)).not.toContain(made.json.id);
      const sale = await sell(asOwner, v, { customerId: made.json.id });
      expect(sale.status).toBe(409);
      await asOwner('PUT', `/v1/customers/${made.json.id}`, {
        version: archived.json.version,
        isActive: true,
      });
      expect((await sell(asOwner, v, { customerId: made.json.id })).status).toBe(201);
    });
  });

  describe('the customer on a sale', () => {
    it('is optional: a walk-in sale has none', async () => {
      const v = await makeVariant();
      const sale = await sell(asCashier, v);
      expect(sale.status, sale.text).toBe(201);
      const detail = await asCashier('GET', `/v1/sales/${sale.json.saleId}`);
      expect(detail.json.customer).toBeNull();
    });

    it('is recorded with the sale, shown on its receipt, and builds a history and summary', async () => {
      const v = await makeVariant();
      const c = await asOwner('POST', '/v1/customers', { name: 'Loyal Lerato', phone: phone() });
      const one = await sell(asCashier, v, { customerId: c.json.id });
      expect(one.status, one.text).toBe(201);
      const two = await sell(asOwner, v, { customerId: c.json.id });
      expect(two.status, two.text).toBe(201);

      const detail = await asCashier('GET', `/v1/sales/${one.json.saleId}`);
      expect(detail.json.customer).toEqual({
        id: c.json.id,
        name: 'Loyal Lerato',
        anonymised: false,
      });

      const history = await asManager('GET', `/v1/customers/${c.json.id}/purchases`);
      expect(history.status).toBe(200);
      expect(history.json.total).toBe(2);
      expect(history.json.items.map((i: any) => i.invoiceNumber)).toEqual([
        two.json.invoiceNumber,
        one.json.invoiceNumber,
      ]);

      const view = await asManager('GET', `/v1/customers/${c.json.id}`);
      expect(view.json.summary).toMatchObject({
        visits: 2,
        spentCents: one.json.totalCents + two.json.totalCents,
        refundedCents: 0,
      });
      expect(view.json.summary.lastVisitAt).toEqual(expect.any(String));
    });

    it('takes refunds off the customer’s spend', async () => {
      const v = await makeVariant();
      const c = await asOwner('POST', '/v1/customers', { name: unique('Refunded') });
      const sale = await sell(asOwner, v, { customerId: c.json.id });
      const detail = await asOwner('GET', `/v1/sales/${sale.json.saleId}`);
      const refund = await asOwner('POST', `/v1/sales/${sale.json.saleId}/refunds`, {
        idempotencyKey: unique('rf')
          .replace(/[^A-Za-z0-9_-]/g, '_')
          .padEnd(10, '0'),
        branchId: mainA,
        reason: 'Faulty',
        items: [{ lineNo: detail.json.items[0].lineNo, quantity: 1 }],
        payments: [{ method: 'cash' }],
      });
      expect(refund.status, refund.text).toBe(201);
      const view = await asOwner('GET', `/v1/customers/${c.json.id}`);
      expect(view.json.summary.visits).toBe(1);
      expect(view.json.summary.refundedCents).toBeGreaterThan(0);
    });

    it('replays an idempotent sale without rewriting its customer', async () => {
      const v = await makeVariant();
      const first = await asOwner('POST', '/v1/customers', { name: unique('First') });
      const second = await asOwner('POST', '/v1/customers', { name: unique('Second') });
      const key = unique('replay')
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .padEnd(10, '0');
      const a = await sell(asOwner, v, { idempotencyKey: key, customerId: first.json.id });
      expect(a.status).toBe(201);
      const b = await sell(asOwner, v, { idempotencyKey: key, customerId: second.json.id });
      expect(b.status).toBe(200);
      expect(b.json.replayed).toBe(true);
      const detail = await asOwner('GET', `/v1/sales/${a.json.saleId}`);
      expect(detail.json.customer.id).toBe(first.json.id);
    });

    it('refuses another business’s customer and a made-up one', async () => {
      const v = await makeVariant();
      const theirs = await asRival('POST', '/v1/customers', { name: 'Rival Customer' });
      expect((await sell(asOwner, v, { customerId: theirs.json.id })).status).toBe(404);
      expect(
        (await sell(asOwner, v, { customerId: '00000000-0000-4000-8000-000000000000' })).status,
      ).toBe(404);
    });

    it('cannot be changed once the sale exists, even by the backend’s own role', async () => {
      const v = await makeVariant();
      const c = await asOwner('POST', '/v1/customers', { name: unique('Fixed') });
      const other = await asOwner('POST', '/v1/customers', { name: unique('Other') });
      const sale = await sell(asOwner, v, { customerId: c.json.id });
      const service = serviceClient(local);
      const change = await service
        .from('sale_customers')
        .update({ customer_id: other.json.id })
        .eq('sale_id', sale.json.saleId);
      expect(change.error).not.toBeNull();
      const remove = await service.from('sale_customers').delete().eq('sale_id', sale.json.saleId);
      expect(remove.error).not.toBeNull();
    });
  });

  describe('anonymising (POPIA erasure)', () => {
    it('blanks the personal data, freezes the customer, and keeps their sales and totals', async () => {
      const v = await makeVariant();
      const p = phone();
      const c = await asManager('POST', '/v1/customers', {
        name: 'Erase Me',
        phone: p,
        email: 'erase@example.com',
        notes: 'Some note',
        marketingConsent: true,
      });
      const sale = await sell(asOwner, v, { customerId: c.json.id });
      const before = await asOwner('GET', `/v1/customers/${c.json.id}`);

      const res = await asOwner('POST', `/v1/customers/${c.json.id}/anonymise`);
      expect(res.status, res.text).toBe(200);
      expect(res.json).toMatchObject({
        name: 'Anonymised customer',
        phone: null,
        email: null,
        notes: null,
        anonymised: true,
        isActive: false,
        marketingConsent: false,
      });
      expect(res.json.summary.spentCents).toBe(before.json.summary.spentCents);
      expect(res.json.summary.visits).toBe(1);

      // The sale is untouched and now names no one.
      const detail = await asOwner('GET', `/v1/sales/${sale.json.saleId}`);
      expect(detail.json.customer).toEqual({
        id: c.json.id,
        name: 'Anonymised customer',
        anonymised: true,
      });

      // Frozen: no edits, no second anonymising, and the phone number is free again.
      expect(
        (
          await asOwner('PUT', `/v1/customers/${c.json.id}`, {
            version: res.json.version,
            name: 'Back',
          })
        ).status,
      ).toBe(409);
      expect((await asOwner('POST', `/v1/customers/${c.json.id}/anonymise`)).status).toBe(409);
      expect(
        (await asOwner('POST', '/v1/customers', { name: 'New owner of number', phone: p })).status,
      ).toBe(201);
      // Not even the backend's own role can change it.
      const direct = await serviceClient(local)
        .from('customers')
        .update({ name: 'Edited' })
        .eq('id', c.json.id);
      expect(direct.error).not.toBeNull();
      // And it cannot go on a new sale.
      expect((await sell(asOwner, v, { customerId: c.json.id })).status).toBe(409);
    });
  });

  describe('audit', () => {
    it('records who did what, without the personal data itself', async () => {
      const made = await asOwner('POST', '/v1/customers', {
        name: 'Audit Anele',
        email: 'audit-secret@example.com',
      });
      await asOwner('PUT', `/v1/customers/${made.json.id}`, {
        version: made.json.version,
        notes: 'secret note text',
      });
      await asOwner('POST', `/v1/customers/${made.json.id}/anonymise`);
      const rows = await serviceClient(local)
        .from('audit_log')
        .select('action, metadata')
        .eq('business_id', businessA)
        .eq('entity_id', made.json.id)
        .order('created_at');
      expect(rows.data?.map((r: any) => r.action)).toEqual([
        'customer.created',
        'customer.updated',
        'customer.anonymised',
      ]);
      const text = JSON.stringify(rows.data);
      expect(text).not.toContain('audit-secret');
      expect(text).not.toContain('secret note');
    });
  });
});
